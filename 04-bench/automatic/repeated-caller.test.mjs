// Keep the independent expectations about counts, scores and durable
// submissions here. The search takes only one compiled program and graph.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { compile } from "../../compiler/bin/model/load.mjs";
import { printRepeatedCallers, repeatedCallers } from "../../compiler/bin/model/repeated-caller.mjs";
import { variants as conference } from "../auto-holdout/fresh/conference/variants.mjs";
import { variants as warehouse } from "../auto-holdout/fresh/warehouse/variants.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const scanner = warehouse.find(v => v.id === "repeat-scan").source;
const reader = conference.find(v => v.id === "repeat-reader").source;

async function inspect(t, source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-repeated-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  writeFileSync(file, source);
  const check = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const report = JSON.parse(check.stdout);
  const { bindings, digest } = await compile(gamma, file);
  const samples = await repeatedCallers(gamma, file, report, digest);
  const text = [];
  printRepeatedCallers(samples, (...parts) => text.push(parts.join(" ")));
  return { file, report, bindings, samples, text: text.join("\n") };
}

// Reopen a real file before every input, including the retransmission.
// State, consumed IDs and commands are read after committing each step.
function restart(file, machine, witness, change = e => e) {
  const path = file + witness.name + ".sqlite";
  const states = [], counts = [], deliveries = [];
  let requests;
  for (const [i, input] of witness.trace.entries()) {
    const db = new SqliteGammaStore({ dbPath: path, bootId: "boot" + i, nowMs: () => input.atMs });
    try {
      if (!i) db.createInstance(machine, "one", input.init);
      else {
        const { accepted, duplicate } = db.dispatchEvent(machine, "one", change(input.event));
        deliveries.push([accepted, duplicate]);
      }
      states.push(db.getState("one").state.tag);
      counts.push(db.db.prepare("SELECT count(*) AS n FROM consumed_events").get().n);
      requests = db.claimPendingOutbox("one", input.atMs, machine.protocol.command);
      if (i < witness.trace.length - 1) assert.deepEqual(requests, []);
    } finally { db.close(); }
  }
  return { states, counts, deliveries, requests };
}

test("two separate counts with one badge can queue the post, redelivery alone cannot", async t => {
  const result = await inspect(t, scanner);
  const { file, bindings: { stocktakeMachine: machine }, samples: s, text } = result;
  assert.equal(s.status, "sampled", s.error);
  assert.equal(s.witnesses.length, 1);
  const [w] = s.witnesses;
  assert.deepEqual([w.kind, w.name, w.event, w.minimum, w.count], ["request", "Inventory.post", "Count", 2, 2]);
  assert.deepEqual(w.payload, { bin: "bin-1", badge: "badge-1", units: 100 });
  assert.deepEqual(w.trace.slice(1).map(x => x.event.payload), Array(3).fill(w.payload));
  assert.deepEqual(w.trace.slice(1).map(x => x.status), ["handled", "duplicate", "handled"]);
  assert.equal(w.trace[1].event.eventId, w.trace[2].event.eventId);
  assert.notEqual(w.trace[1].event.eventId, w.trace[3].event.eventId);
  const expected = { sheet: "sheet-1", bin: "bin-1", units: 100 };
  assert.deepEqual(w.requests, [{ kind: "Inventory.post", attemptId: 1, payload: expected }]);
  const db = restart(file, machine, w);
  assert.deepEqual(db.states, ["Open", "Matching", "Matching", "Posting"]);
  assert.deepEqual(db.deliveries, [[true, false], [false, true], [true, false]]);
  assert.deepEqual(db.counts, [0, 1, 1, 2]);
  assert.deepEqual(db.requests.map(r => r.payload), [expected]);
  assert.match(text, /2 separate Count submissions with identical data queued Inventory.post/);
  assert.match(text, /L31 → L42/);
  assert.match(text, /SQLite ignored a redelivery of the first ID/);

  // A caller that reuses its ID even for the last submission stays waiting.
  const old = restart(file + ".old", machine, w, e => ({ ...e, eventId: "constant" }));
  assert.deepEqual(old.states, ["Open", "Matching", "Matching", "Matching"]);
  assert.deepEqual(old.counts, [0, 1, 1, 1]);
  assert.deepEqual(old.requests, []);
});

test("three different conference decisions can each follow a repeated review", async t => {
  const { file, bindings: { submissionMachine: machine }, samples: s } = await inspect(t, reader);
  assert.equal(s.status, "sampled", s.error);
  assert.deepEqual(s.unreached, []);
  const scores = { Declined: 1, Poster: 4, Oral: 5 };
  assert.deepEqual(s.witnesses.map(w => w.name).sort(), Object.keys(scores).sort());
  for (const w of s.witnesses) {
    assert.equal(w.kind, "terminal");
    assert.equal(w.count, 2);
    assert.equal(w.event, "Review");
    assert.deepEqual(w.payload, { reviewer: "reviewer-1", score: scores[w.name], expert: true });
    assert.deepEqual(w.trace.slice(1).map(x => x.event.payload), Array(3).fill(w.payload));
    assert.deepEqual(w.views, { v1: w.name });
    const db = restart(file, machine, w);
    assert.deepEqual(db.states, ["Submitted", "OneReport", "OneReport", w.name]);
    assert.deepEqual(db.counts, [0, 1, 1, 2]);
    assert.deepEqual(db.requests, []);
  }
});

test("the same minimum with a distinctness test has no sampled witness", async t => {
  for (const variants of [warehouse, conference]) {
    const { samples: s, text } = await inspect(t, variants[0].source);
    assert.equal(s.status, "sampled", s.error);
    assert.ok(s.explored.handled > 0);
    assert.deepEqual(s.witnesses, []);
    assert.ok(s.unreached.length && s.unreached.every(t => t.minimum === 2));
    assert.equal(text, "");
  }
});

test("an executable guard missing from the model can block the apparent post", async t => {
  const source = scanner + "\ncontract { enforce skip on Inventory.post(s, b, u) => false }\n";
  const { samples: s, report } = await inspect(t, source);
  assert.equal(report.automatic.omittedRuntimeRules, 1);
  assert.equal(s.program.enforcements, 1);
  assert.ok(s.explored.rejected > 0);
  assert.ok(s.gaps.includes("ContractError"));
  assert.deepEqual(s.witnesses, []);
  assert.equal(s.unreached[0].name, "Inventory.post");
});

function sequence(n, payload = " { token: Token }") {
  const states = Array.from({ length: n }, (_, i) => "Mark" + i);
  const handlers = states.map((s, i) => "state " + s + " { on Vote => enter " + (states[i + 1] ?? "Done") + " }");
  return "module Register\nversion 1\ntype Token { user_id: String, active: Bool }\n" +
    "event { Vote" + payload + " }\nstates v1 { " + states.join(" ") + " terminal Done }\n" +
    "machine Register() { init() => enter Mark0\n" + handlers.join("\n") + "\n}\n";
}

test("three identical nested inputs work, a changed generated program invalidates the run", async t => {
  const { file, samples: s, report } = await inspect(t, sequence(3));
  assert.equal(s.status, "sampled", s.error);
  const [w] = s.witnesses;
  assert.equal(w.minimum, 3);
  assert.equal(w.count, 3);
  assert.deepEqual(w.payload, { token: { userId: "userId-1", active: true } });
  writeFileSync(file, sequence(2));
  const changed = await repeatedCallers(gamma, file, report, s.program.digest);
  assert.equal(changed.status, "unverified");
  assert.match(changed.error, /changed/);
  assert.deepEqual(changed.witnesses, []);
});

test("the search respects bounds and skips events without payloads or a repeated requirement", async t => {
  const { samples: s } = await inspect(t, sequence(7));
  assert.equal(s.bounds.submissions, 6);
  assert.ok(s.gaps.includes("submissions"));
  assert.deepEqual(s.witnesses, []);
  assert.equal((await inspect(t, sequence(1))).samples, undefined);
  assert.equal((await inspect(t, sequence(2, ""))).samples, undefined);
});

test("an earlier pending request stays outside the caller-only sample", async t => {
  const source = sequence(2).replace("machine Register()", [
    "external Gauge { send readonly read(timeout: Duration) -> Ready | TimedOut }",
    "machine Register() uses Gauge",
  ].join("\n")).replace("init() => enter Mark0", "init() => { send Gauge.read(timeout: 1s) enter Mark0 }")
    .replace("state Mark0 {", "state Mark0 { on Gauge.read::{Ready | TimedOut} => stay Mark0");
  const { samples: s } = await inspect(t, source);
  assert.equal(s.status, "unreached", s.error);
  assert.deepEqual(s.gaps, ["initial request"]);
  assert.deepEqual(s.witnesses, []);
});

test("a one-file review gives the submissions and makes no fault claim", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-repeated-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "app.gamma"), scanner);
  const r = invoke(dir, gamma, ["review", "app.gamma", "--out", "report"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ANALYZED/m);
  assert.match(r.stdout, /2 separate Count submissions with identical data queued Inventory.post/);
  assert.match(r.stdout, /ignored a redelivery of the first ID/);
});
