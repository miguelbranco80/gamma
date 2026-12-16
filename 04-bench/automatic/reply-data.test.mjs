import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { ContractError, createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { subjects } from "../auto-holdout/subjects.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const badge = edit => subjects.find(r => r.id === "badge/" + edit).source;

function program(t, text) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-reply-data-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  writeFileSync(file, text);
  return file;
}

function source(file) {
  const report = invoke(dirname(file), gamma, ["verify", file, "--automatic", "--json"]);
  assert.equal(report.status, 0, report.stderr + report.stdout);
  const analysis = JSON.parse(report.stdout);
  assert.equal(analysis.status, "analyzed");
  return analysis.requestSources.replyData;
}

async function runBadge({ badgeMachine, badgeViews }, caption, code, lookup = false) {
  let now = 0;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fresh", nowMs: () => now });
  const printed = [];
  const runner = createRunner(badgeMachine, store, {
    async execSend({ kind, payload }) {
      if (kind === "Press.proof") return { tag: "Ready", value: caption };
      if (kind === "Press.receipt") return { tag: "Found", value: code };
      assert.equal(kind, "Press.print");
      printed.push(payload);
      return lookup ? { tag: "TimedOut" } : { tag: "Printed", value: code };
    },
    execEmit: assert.fail,
  });
  try {
    runner.create("one", { order: "order", person: "Lin" });
    await runner.pumpUntilQuiescent("one", 8);
    assert.deepEqual(runner.getState("one").state, { tag: "Cooling", value: caption });
    now = 7000;
    await runner.pumpUntilQuiescent("one", 8);
    const state = runner.getState("one").state;
    assert.deepEqual(state, { tag: "Collected", value: code });
    return { printed, view: badgeViews.v1(state), state };
  } finally { store.close(); }
}

test("a saved reply reaches no outgoing message even across a timer and a second state", async t => {
  const file = program(t, badge("wrong-caption"));
  const r = source(file);
  assert.equal(r.examined, 3);
  assert.deepEqual(r.onlyCopies, [
    { reply: "Press.proof::Ready", line: 29, receivedIn: "Rendering", savedIn: ["Cooling", "Printing"] },
  ]);
  assert.deepEqual(r.writesInStorageStates, [{ state: "Cooling", operation: "Press.print", line: 36 }]);
  const text = invoke(dirname(file), gamma, ["review", file]).stdout;
  assert.match(text, /Press\.proof::Ready at L29.*Cooling, Printing/);
  assert.match(text, /Press\.print\.text ← person/);
  for (const candidate of [program(t, badge("unchanged")), file]) {
    const { bindings } = await compile(gamma, candidate);
    for (const caption of ["Dr Lin", "Professor Lin"]) {
      const run = await runBadge(bindings, caption, "P1");
      assert.deepEqual(run.printed, [{ order: "order", text: candidate === file ? "Lin" : caption }]);
    }
  }
});

test("a literal public answer can hide stored values from both the first write and a lookup", async t => {
  const file = program(t, badge("wrong-answer"));
  const r = source(file);
  assert.deepEqual(r.onlyCopies, [
    { reply: "Press.print::Printed", line: 43, receivedIn: "Printing", savedIn: ["Collected"] },
    { reply: "Press.receipt::Found", line: 52, receivedIn: "Checking", savedIn: ["Collected"] },
  ]);
  assert.deepEqual(r.terminalLiterals, [{ state: "Collected", view: "v1", line: 62, value: "Badge issued" }]);
  assert.match(invoke(dirname(file), gamma, ["review", file]).stdout, /view v1 at L62 returns "Badge issued"/);
  for (const candidate of [program(t, badge("unchanged")), file]) {
    const { bindings } = await compile(gamma, candidate);
    for (const lookup of [false, true]) {
      const runs = await Promise.all(["P1", "P2"].map(code => runBadge(bindings, "Dr Lin", code, lookup)));
      assert.deepEqual(runs.map(r => r.view), candidate === file ? ["Badge issued", "Badge issued"] : ["Badge P1", "Badge P2"]);
      // A host returning raw storage instead of the declared view changes what callers see.
      assert.deepEqual(runs.map(r => r.state.value), ["P1", "P2"]);
    }
  }
});

test("copies, aliasing and loops are followed, any other mention prevents the finding", t => {
  for (const item of subjects.filter(r => r.app === "badge" && r.group === "control")) {
    assert.deepEqual(source(program(t, item.source)).onlyCopies, [], item.id);
  }
  const loop = badge("wrong-caption")
    .replace("enter Cooling(text)", "let a = text let b = a enter Cooling(b)")
    .replace("ignore Refresh\n    on Dry", "on Refresh => { stay Cooling(text) }\n    on Dry");
  const inspect = text => source(program(t, text)).onlyCopies;
  assert.equal(inspect(loop).length, 1);
  assert.deepEqual(inspect(loop.replace("Printing(text) => \"Pending\"", "Printing(text) => text")), []);
  assert.deepEqual(inspect(loop.replace("stay Cooling(text)", 'if text == "rare" { enter Desk } else { stay Cooling(text) }')), []);
  assert.deepEqual(inspect(loop.replace("let a = text", 'if true { enter Desk } else { let a = text')
    .replace("enter Cooling(b)", 'if b == "rare" { enter Desk } else { enter Cooling(b) } }')), []);
  const helper = loop.replace("machine Badge(", 'fn ignore_it(x: String) -> String { "fixed" }\nmachine Badge(');
  assert.deepEqual(inspect(helper.replace("order, person, timeout", "order, ignore_it(text), timeout")), []);
  const both = badge("wrong-answer") + badge("unchanged").slice(badge("unchanged").indexOf("view v1")).replace("view v1", "view v2");
  assert.deepEqual(inspect(both), []);
  assert.deepEqual(inspect(badge("wrong-answer").split("view v1")[0]), []);
  const task = stripped("compiler/starter/main.gamma").replace("Returned(answer) => answer", 'Returned(answer) => "fixed"');
  assert.deepEqual(inspect(task), []);
});

test("the same reply tag is tracked per handler, even when a new binding shadows saved data", t => {
  const both = readFileSync(join(import.meta.dirname, "permits.gamma"), "utf8");
  const inspect = text => source(program(t, text)).onlyCopies.map(r => [r.receivedIn, r.savedIn]);
  assert.deepEqual(inspect(both), []); // A helper might use either argument.
  const first = both.replace("choose(first, second)", "first.grant_id");
  assert.deepEqual(inspect(first), [["Again", []]]);
  assert.deepEqual(inspect(first.replace("Approved(second)", "Approved(first)")), [["Checking", ["Again"]]]);
});

test("a reply value can still matter to separate runtime rules", async t => {
  const path = "04-bench/exp6-first-use/files/main.gamma";
  const full = readFileSync(resolve(import.meta.dirname, "../..", path), "utf8");
  for (const input of [full, stripped(path)]) {
    const file = program(t, input);
    const fact = source(file);
    assert.deepEqual(fact.onlyCopies.map(r => [r.reply, r.savedIn]), [["Vault.publish::Stored", []], ["Vault.lookup::Found", []]]);
    assert.match(fact.scope, /owner rules/);
    const { archiveMachine } = (await compile(gamma, file)).bindings;
    const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "fresh", nowMs: () => 0 });
    const runner = createRunner(archiveMachine, store, {
      async execSend({ kind }) {
        if (kind === "Vault.inspect") return { tag: "Vacant" };
        assert.equal(kind, "Vault.publish");
        return { tag: "Stored", value: "other" };
      },
      execEmit: assert.fail,
    });
    try {
      runner.create("one", { id: "handle", data: "hello", sha256: "expected" });
      const run = runner.pumpUntilQuiescent("one", 8);
      if (input === full) await assert.rejects(run, ContractError);
      else await run;
      assert.equal(runner.getState("one").state.tag, input === full ? "Publishing" : "Archived");
    } finally { store.close(); }
  }
});
