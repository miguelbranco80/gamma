import assert from "node:assert/strict";
import { test } from "node:test";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { compile } from "../../compiler/bin/model/load.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const original = readFileSync(join(import.meta.dirname, "permits.gamma"), "utf8");
const changed = original.replace("first.grant_id", "second.grant_id");
const owner = "\ncontract { enforce chosen on Desk.pay(sent, token) => sent == original }\n";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-permits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = (label, text) => {
    const file = join(dir, label + ".gamma");
    writeFileSync(file, text);
    return file;
  };
  const run = (...args) => {
    const p = invoke(dir, gamma, [...args, "--json"]);
    assert.match(p.stdout, /^\{/, p.stderr);
    return JSON.parse(p.stdout);
  };
  return { dir, store, run };
}

async function actual(file, count = 2, reject = false) {
  const { bindings: { dispatchMachine } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  const subjects = [], payments = [];
  const runner = createRunner(dispatchMachine, db, {
    execEmit: assert.fail,
    execSend: async ({ kind, payload }) => {
      if (kind === "Desk.check") {
        subjects.push(payload.subject);
        const value = { grantId: payload.subject + "/" + subjects.length };
        if (count > 2) value.retry = subjects.length < count;
        return { tag: "Approved", value };
      }
      assert.equal(kind, "Desk.pay");
      payments.push(payload);
      return { tag: "Paid" };
    },
  });
  try {
    runner.create("op", { original: "A", alternate: "B" });
    async function pump() {
      for (let i = 0; i <= count; i++) await runner.pump("op");
    }
    if (reject) await assert.rejects(pump, /Contract chosen failed on Desk.pay/);
    else await pump();
    assert.deepEqual(subjects, ["A", ...Array(count - 1).fill("B")]);
    return payments;
  } finally { db.close(); }
}

test("checking A and B in sequence does not make their two grants interchangeable", async t => {
  const { dir, store, run } = fixture(t);
  const a = store("a", original), b = store("b", changed);
  for (const [file, state, later, subject, grant] of [[a, "Checking", 1, "original", "A/1"], [b, "Again", 0, "alternate", "B/2"]]) {
    const r = run("review", file);
    assert.equal(r.status, "analyzed", r.error);
    const uses = r.evidence.current.requestSources;
    assert.deepEqual(uses.fields.find(f => f.name === "Desk.pay.grant").copyFrom, [["input", "Desk.check::Approved", "grantId"]]);
    assert.deepEqual(uses.replyOrigins, [{ field: "Desk.pay.grant", sources: [{
      reply: "Desk.check::Approved", receivedIn: state, later, saturated: false, path: ["grantId"],
    }] }]);
    assert.deepEqual(uses.replyRequests[0].fields[0].term, ["arg", subject]);
    assert.equal(r.replyOrigins[0].replies[0].links[0].equal, file === a);
    assert.ok(r.evidence.currentExecutions.explored.answers > 0);
    assert.deepEqual(await actual(file), [{ subject: "A", grant }]);
  }
  assert.match(invoke(dir, gamma, ["review", b]).stdout, /Desk.check.subject uses arg.alternate.*Desk.pay.subject uses arg.original/);
  const result = run("review", a, b);
  assert.equal(result.status, "changed", result.error);
  assert.ok(result.changes.some(m => m.kind === "reply-origin" && m.subject === "Desk.pay.grant"));
  assert.ok(result.evidence.search.change.replayed);
});

test("the declared subject rule accepts the second answer, yet still rejects the other subject", async t => {
  const { store, run } = fixture(t);
  const bad = changed.replace("Desk.pay(original", "Desk.pay(alternate");
  for (const [name, code, grant] of [["first", original, "A/1"], ["second", changed, "B/2"], ["other", bad, null]]) {
    const file = store(name, code + owner);
    const r = run("verify", file, "--require", "Send_chosen");
    assert.equal(r.status, grant ? "bounded" : "unverified", JSON.stringify(r.diagnostics));
    assert.deepEqual(await actual(file, 2, !grant), grant ? [{ subject: "A", grant }] : []);
  }
});

test("same handler twice can still distinguish the earlier occurrence without claiming a unique issuing subject", async t => {
  const { store, run } = fixture(t);
  const same = original.replace("Checking Again(Permit)", "Checking { saved: Option<Permit> }")
    .replace("enter Checking", "enter Checking { saved: None }")
    .replace(/  state Checking \{[^]*?  state Paying/, `  state Checking(s) {
    on Desk.check::Approved(second) => match s.saved {
      None => { send Desk.check(alternate, timeout: 1s) stay Checking { saved: Some(second) } }
      Some(first) => { send Desk.pay(original, choose(first, second), timeout: 1s) enter Paying }
    }
    on Desk.check::TimedOut => enter Done
  }
  state Paying`);
  for (const [code, later, grant] of [[same, 1, "A/1"], [same.replace("first.grant_id", "second.grant_id"), 0, "B/2"]]) {
    const file = store("same" + later, code);
    const r = run("review", file);
    assert.equal(r.status, "analyzed", r.error ?? JSON.stringify(r.evidence.current?.diagnostics));
    const uses = r.evidence.current.requestSources;
    assert.equal(uses.replyOrigins[0].sources[0].later, later);
    assert.equal(uses.replyRequests[0].fields[0].term, null);
    assert.equal(uses.replyRequests[0].lines.length, 2);
    assert.deepEqual(await actual(file), [{ subject: "A", grant }]);
  }
});

test("a lasting saved permit can survive more replies than the age limit", async t => {
  const { store, run } = fixture(t);
  const loop = original.replace("grant_id: String", "grant_id: String, retry: Bool")
    .replace("send Desk.pay(original", "if second.retry { send Desk.check(alternate, timeout: 1s) stay Again(first) }\n      else { send Desk.pay(original")
    .replace("enter Paying", "enter Paying }");
  const file = store("looping", loop);
  const r = run("review", file);
  assert.equal(r.status, "analyzed", JSON.stringify(r.evidence.current?.diagnostics));
  const origins = r.evidence.current.requestSources.replyOrigins[0].sources;
  assert.deepEqual(origins.map(a => a.later), [1,2,3,4,5,6,7,8]);
  assert.equal(origins.at(-1).saturated, true);
  assert.deepEqual(await actual(file, 13), [{ subject: "A", grant: "A/1" }]);
});

test("change only the issuing field or the answer age and the independent samples disagree", async t => {
  const { dir, store, run } = fixture(t);
  const file = store("proof", original), out = join(dir, "model");
  const base = run("verify", file, "--automatic", "--out", out);
  assert.equal(base.status, "analyzed");
  for (const change of [
    s => { s.replyOrigins[0].sources[0].later = 0; },
    s => { s.replyRequests[0].fields[0].term = ["arg", "alternate"]; },
  ]) {
    const report = structuredClone(base);
    change(report.requestSources);
    writeFileSync(join(out, "report.json"), JSON.stringify(report));
    const checked = await crosscheck(gamma, file, out);
    assert.equal(checked.status, "disagreement", checked.error);
    assert.equal(checked.disagreement.field, "Desk.pay.grant");
    assert.ok(checked.disagreement.replayed);
  }
});
