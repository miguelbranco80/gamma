import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { graph, readArchive } from "./archive.mjs";
import { certificates } from "./certificates.mjs";

const root = resolve(import.meta.dirname, "../../..");
const gamma = process.env.GAMMA ?? join(root, "compiler/bin/gamma");
const local = join(root, "tools/lean-4.22.0/bin/lean");
const lean = process.env.LEAN ?? (existsSync(local) ? local : "lean");
const checker = join(import.meta.dirname, "check.mjs");

// Only ordinary code goes to Gamma. The expected maxima below are independent
// test oracles. The certificate reader and proof template never see them.
const source = `module Relay
version 1

external Sink {
  send put(timeout: Duration) -> Saved | TimedOut | UncertainCrash
  send readonly inspect(timeout: Duration) -> Found | TimedOut
  send readonly other(timeout: Duration) -> Known | TimedOut
}
event { Go }
states v1 {
  Sending Checking Unreached Elsewhere terminal Direct terminal Finished
}
machine Relay() uses Sink {
  init() => { send Sink.put(timeout: 1s) enter Sending }
  state Sending {
    ignore Go
    on Sink.put::Saved => enter Direct
    on Sink.put::{TimedOut | UncertainCrash} => { send Sink.inspect(timeout: 1s) enter Checking }
  }
  state Checking {
    ignore Go
    on Sink.inspect::{Found | TimedOut} => enter Finished
  }
  state Unreached {
    on Go => { send Sink.other(timeout: 1s) enter Elsewhere }
  }
  state Elsewhere {
    ignore Go
    on Sink.other::{Known | TimedOut} => enter Finished
  }
}
`;

function run(cmd, args, status = 0) {
  const call = spawnSync(cmd, args, { encoding: "utf8", timeout: 90000 });
  assert.ifError(call.error);
  assert.equal(call.status, status, call.stdout + call.stderr);
  return call.stdout + call.stderr;
}

function fixture(t, program = source) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-bounds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.gamma"), archive = join(dir, "model"), proof = join(dir, "proof");
  writeFileSync(file, program);
  run(gamma, ["verify", file, "--automatic", "--out", archive]);
  const input = readArchive(archive);
  const text = run(process.execPath, [checker, archive, proof]);
  const result = JSON.parse(readFileSync(join(proof, "report.json"), "utf8"));
  const code = () => readFileSync(join(proof, "Bounds.lean"), "utf8");
  function reject(change, reason) {
    const broken = structuredClone(input);
    change(broken, broken.report.automatic.requests);
    assert.throws(() => certificates(graph(broken), broken.report), reason);
  }
  function kernel(change, reason) {
    const bad = join(dir, "Broken.lean");
    const original = code(), changed = change(original);
    assert.notEqual(original, changed);
    writeFileSync(bad, changed);
    assert.match(run(lean, ["-DwarningAsError=true", "-j1", bad], 1), reason);
  }
  return { input, dir, archive, proof, text, result, reject, kernel };
}

test("count Init, respect parallel labels and certify zero requests at an unreachable site", t => {
  const { input, result, reject, kernel, archive, dir } = fixture(t);
  assert.equal(result.status, "proved");
  assert.deepEqual(result.axioms, []);
  assert.deepEqual(result.requests.map(r => [r.operation, r.maxSends]), [
    ["Sink.put", 1], ["Sink.inspect", 1], ["Sink.other", 0],
  ]);
  assert.equal(result.requests.flatMap(r => r.proved).length, 6);
  reject((_, rows) => rows.pop(), /missing or duplicate request/);
  reject((_, rows) => rows[0].issueActions.pop(), /issue actions/);
  reject((_, rows) => rows[0].kind = "read", /ambiguous request kind/);
  reject((_, rows) => rows[1].issueActions.pop(), /issue actions/);
  reject((_, rows) => rows[1].witness.trace[1].action = "Step_Sending_Sink_put__Saved", /invalid witness/);
  reject((_, rows) => rows[0].maxSends++, /invalid finite maximum/);
  reject(a => a.dot = a.dot.replace(/^-?\d+ -> -?\d+ \[label=.*\n/m, ""), /DOT edge count/);
  reject(a => a.log = a.log.replace("0 states left on queue", "1 states left on queue"), /TLC summary/);
  reject(a => a.report.policy = "owner", /strictly equal/);
  reject(a => a.tla = a.tla.replace("outbox' = \"Sink.inspect\"", "outbox' = \"NONE\""), /outbox at/);
  const vertex = graph(input).vertices.findIndex(v => v.tag === "Direct");
  // Preserve every local inequality and the original optimum while making a
  // different branch's stored suffix estimate too large.
  reject((_, rows) => rows[1].remaining[vertex] = 1, /non-tight remaining table/);
  const out = join(dir, "altered");
  input.report.automatic.requests[1].remaining.fill(0);
  writeFileSync(join(archive, "report.json"), JSON.stringify(input.report));
  assert.match(run(process.execPath, [checker, archive, out], 1), /initial count/);
  assert.ok(!existsSync(join(out, "report.json")));

  // Bypass the JS reader too. Lowering a rank breaks the all-edges theorem,
  // and a witness must select an actual graph edge.
  // The same name appearing twice in one command list must count twice.
  kernel(s => s.replace(/initialIssues : List Nat := \[(\d+)\]/, "initialIssues : List Nat := [$1, $1]"),
    /type mismatch|application type mismatch/i);
  kernel(s => s.replace(/^def request\d+Rank \(s : Nat\) : Nat := .+$/m,
    match => match.split(" (s :")[0] + " (_ : Nat) : Nat := 0"), /decide[\s\S]*is false/);
  kernel(s => s.replace(/selected \d+ rfl/, "selected 999 rfl"), /type mismatch[\s\S]*pick edges 999/);
});

test("a single edit gives an unbounded replacement loop even when occupancy is unchanged", t => {
  const { input, result, reject, kernel } = fixture(t, source.replace(
    "send Sink.inspect(timeout: 1s) enter Checking", "send Sink.put(timeout: 1s) stay Sending"));
  const put = result.requests.find(r => r.operation === "Sink.put");
  assert.equal(put.maxSends, null);
  assert.match(put.proved[0], /Unbounded$/);
  assert.deepEqual(result.axioms, []);
  const g = graph(input);
  const retry = g.edges.find(e => e.event === "Sink.put::TimedOut");
  assert.deepEqual(g.vertices[retry.src].pending, g.vertices[retry.dst].pending);
  assert.deepEqual(retry.sends, ["Sink.put"]);
  reject(a => a.tla = a.tla.replace("outbox' = \"Sink.put\"", "UNCHANGED outbox"), /reply left pending/);
  reject((_, rows) => rows[0].witness.cycleStart++, /different snapshot|invalid cycle start/);
  reject((_, rows) => rows[0].reissueAfterLoss = null, /missing reissue/);
  reject((_, rows) => rows[0].remaining = [], /strictly equal/);
  kernel(s => s.replace(/(intro n prev[\s\S]*?selected )\d+ rfl/, "$1999 rfl"), /type mismatch[\s\S]*pick edges 999/);
});

test("one replacement in a set-valued outbox leaves the other request untouched", t => {
  const { result, reject } = fixture(t, `module Pair
version 1
external Fan {
  send push(timeout: Duration) -> Ack | TimedOut | UncertainCrash
  send readonly read(timeout: Duration) -> Ready | TimedOut
}
states v1 { Waiting terminal Done }
machine Pair uses Fan {
  init() => {
    send Fan.push(timeout: 1s)
    send Fan.read(timeout: 1s)
    enter Waiting
  }
  state Waiting {
    on Fan.push::Ack => enter Done
    on Fan.push::{TimedOut | UncertainCrash} => { send Fan.push(timeout: 1s) stay Waiting }
    on Fan.read::{Ready | TimedOut} => enter Done
  }
}`);
  assert.deepEqual(result.requests.map(r => [r.operation, r.maxSends]), [["Fan.push", null], ["Fan.read", 1]]);
  reject(a => a.tla = a.tla.replace('(outbox \\ {"Fan.push"}) \\cup {"Fan.push"}', 'outbox \\ {"Fan.push"}'),
    /outbox at/);
});

test("named lanes prove two separate bounds and preserve the common method", t => {
  const program = readFileSync(join(root, "04-bench/automatic/lanes/race.gamma"), "utf8");
  const { result, reject } = fixture(t, program);
  assert.equal(result.status, "proved");
  assert.deepEqual(result.axioms, []);
  assert.deepEqual(result.requests.map(r => [r.operation, r.maxSends]), [["Api.read.left", 1], ["Api.read.right", 1]]);
  reject((_, rows) => rows[0].lane = "right", /lane for/);
  reject((_, rows) => rows[1].method = "Api.other", /adapter method for/);
});

test("an empty operation set never advertises proof success", t => {
  const { result, proof } = fixture(t, "module Empty\nversion 1\nstates v1 { terminal Done }\nmachine Empty { init() => enter Done }");
  assert.equal(result.status, "no-requests");
  assert.deepEqual(result.requests, []);
  assert.ok(!existsSync(join(proof, "Bounds.lean")));
});

// Both batches have the same reply handler per operation. The third
// initial read may be cancelled by the first success, or fail by itself.
const batches = `module Batches
version 1
external Catalog {
  send readonly exists(ref: String, timeout: Duration) -> Found | TimedOut
}
event { Stop }
states v1 { First Second terminal Done }
machine Batches uses Catalog {
  init() => {
    send Catalog.exists("one", timeout: 1s)
    send Catalog.exists("two", timeout: 1s)
    send Catalog.exists("three", timeout: 1s)
    enter First
  }
  state First {
    on Stop => enter Done
    on Catalog.exists::TimedOut => stay First
    on Catalog.exists::Found => {
      send Catalog.exists("four", timeout: 1s)
      send Catalog.exists("five", timeout: 1s)
      enter Second
    }
  }
  state Second {
    on Stop => enter Done
    ignore Catalog.exists::TimedOut
    on Catalog.exists::Found => enter Done
  }
}`;

test("a read batch can drain one at a time, or be replaced in full on entry", async t => {
  const { input, result, reject, kernel, dir, archive } = fixture(t, batches);
  const [op] = input.report.automatic.operations;
  assert.equal(op.maxPending, 3);
  assert.equal(op.sameAttemptForever, null);
  assert.equal(op.replaceBeforeReply.trace.at(-1).event, "Catalog.exists::Found");
  assert.equal(result.requests[0].maxSends, 5);
  assert.deepEqual(result.axioms, []);
  const [row] = input.report.automatic.requests;
  assert.equal(row.issueCounts.Init, 3);
  assert.deepEqual(Object.values(row.issueCounts).sort(), [2, 3]);
  const g = graph(input);
  for (const [tag, sizes] of [["First", [0,1,2,3]], ["Second", [0,1,2]]]) {
    assert.deepEqual(g.vertices.filter(v => v.tag === tag).map(v => v.pending.length).sort(), sizes);
  }
  assert.ok(g.edges.some(e => e.label.startsWith("IgnoreReply_") && g.vertices[e.src].pending.length === 2 &&
    g.vertices[e.dst].pending.length === 1));
  const { crosscheck } = await import("../../../compiler/bin/model/crosscheck.mjs");
  const observations = await crosscheck(gamma, join(dir, "input.gamma"), archive);
  assert.equal(observations.status, "sampled", JSON.stringify(observations.disagreement));
  assert.ok(observations.explored.decisions >= 10);
  reject((_, rows) => rows[0].issueCounts.Init = 1, /wrong issue counts/);
  reject(a => a.report.automatic.operations[0].maxPending = 2, /peak occupancy/);
  reject(a => a.tla = a.tla.replace('THEN "Catalog.exists#3"', 'THEN "Catalog.exists#2"'), /wrong slot retirement/);
  reject(a => a.tla = a.tla.replace('outbox = {"Catalog.exists", "Catalog.exists#2", "Catalog.exists#3"}',
    'outbox = {"Catalog.exists", "Catalog.exists#3"}'), /sparse slots/);
  kernel(s => s.replace("names.count op", "if names.contains op then 1 else 0"), /type mismatch/i);

  const file = join(dir, "claims.gamma");
  const policy = `
contract {
  invariant bound: always (sent(Catalog.exists) <= 5)
  witness pending_sibling: pending(Catalog.exists) && seen(Catalog.exists::TimedOut)
  witness second_batch: sent(Catalog.exists) == 5 && in Second
}`;
  writeFileSync(file, batches + policy);
  const good = JSON.parse(run(gamma, ["verify", file, "--json"]));
  assert.equal(good.status, "bounded");
  assert.deepEqual(good.witnesses.map(w => w.status), ["reached", "reached"]);
  writeFileSync(file, batches + policy.replace("<= 5", "<= 4"));
  const bad = JSON.parse(run(gamma, ["verify", file, "--json"], 1));
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.claims.find(r => r.status === "violated").name, "Inv_bound");
});

test("a bound must cover ALL starts, even two batches of different sizes in the same state", async t => {
  const program = batches.replace("machine Batches uses", "machine Batches(small: Bool) uses")
    .replace("init() => {", `init() => {
    if small { send Catalog.exists("one", timeout: 1s) enter First } else {`)
    .replace("enter First\n", "enter First\n    }\n");
  const { input, result, reject, kernel, dir, archive } = fixture(t, program);
  assert.deepEqual(result.axioms, []);
  assert.equal(result.requests[0].maxSends, 5);
  const g = graph(input);
  assert.equal(g.starts.length, 2);
  assert.deepEqual(g.starts.map(s => s.sends.length).sort(), [1, 3]);
  const narrow = g.starts.find(s => s.sends.length === 1);
  const wide = g.starts.find(s => s.sends.length === 3);
  const [req] = input.report.automatic.requests;
  assert.equal(req.witness.trace[0].action, wide.label);
  assert.equal(req.issueCounts[wide.label], 3);
  assert.equal(req.issueCounts[narrow.label], 1);
  assert.equal(req.remaining[wide.at], 2);
  // The narrow batch alone is reachable from the wide one on two
  // timeouts. Losing its initial marker leaves every node reachable.
  reject(a => a.dot = a.dot.replace(/,style = filled\]/g, "];"), /missing initial state/);
  reject(a => a.tla = a.tla.replace("\\/ InitialCase_1", "\\/ InitialCase_0"), /initial alternatives/);
  reject(a => a.tla = a.tla.replace('outbox = {"Catalog.exists"}', "outbox = {}"), /initial state/);
  reject(a => a.report.inputCoverage.initialPaths = 1, /initial paths/);
  reject(a => a.log = a.log.replace("2 distinct states generated", "1 distinct state generated"), /initial paths/);
  reject((_, [b]) => b.witness.trace[0].action = "Init", /invalid initial action/);
  // All local rank inequalities, the smaller witness and every other
  // check still hold. Only the *other* initial budget rules this out.
  reject((_, [b]) => { b.witness.trace[0].action = narrow.label; b.maxSends = 3; }, /initial count exceeds/);
  // Bypass JS. Every added start needs its own budget and the attaining
  // prefix must start at a real member of the exact list.
  kernel(s => s.replace(/^def starts .+$/m, line => line.slice(0, -1) + ", (0, [0,0,0,0,0,0])]"),
    /decide[\s\S]*is false/);
  kernel(s => s.replace(/selected \(es := starts\) \d+ rfl/, "selected (es := starts) 999 rfl"),
    /type mismatch[\s\S]*pick starts 999/i);

  const file = join(dir, "input.gamma");
  const { crosscheck } = await import("../../../compiler/bin/model/crosscheck.mjs");
  const observed = await crosscheck(gamma, file, archive);
  assert.equal(observed.status, "sampled", JSON.stringify(observed.disagreement));
  assert.ok(observed.explored.starts >= 2);
  const { compile } = await import("../../../compiler/bin/model/load.mjs");
  const { SqliteGammaStore } = await import("@gamma/runtime");
  const { bindings: { batchesMachine: m } } = await compile(gamma, file);
  const db = new SqliteGammaStore({ dbPath: ":memory:", bootId: "test", nowMs: () => 0 });
  t.after(() => db.close());
  for (const small of [true, false]) {
    const id = String(small);
    db.createInstance(m, id, { small });
    const pending = () => db.claimPendingOutbox(id, 0, m.protocol.command);
    const first = pending();
    assert.equal(first.length, small ? 1 : 3);
    const { attemptId, claimGen } = first[0];
    db.dispatchEvent(m, id, { kind: "Catalog.exists::Found", attemptId, claimGen });
    assert.equal(pending().length, 2);
  }
  // A different program starts with two requests. This snapshot does
  // exist later in the right graph. It must fail on creation itself.
  writeFileSync(file, program.replace('send Catalog.exists("three", timeout: 1s)', ""));
  const changed = await crosscheck(gamma, file, archive);
  assert.equal(changed.status, "disagreement", changed.error);
  assert.equal(changed.disagreement.trace.length, 1);
  assert.equal(changed.disagreement.replayed, true);

  const policy = `
contract {
  invariant total: always (sent(Catalog.exists) <= 5)
  witness one: sent(Catalog.exists) == 1
  witness three: sent(Catalog.exists) == 3
  witness five: sent(Catalog.exists) == 5
}`;
  writeFileSync(file, program + policy);
  const good = JSON.parse(run(gamma, ["verify", file, "--json"]));
  assert.equal(good.status, "bounded");
  assert.deepEqual(good.witnesses.map(w => w.trace.length), [1,1,2]);
  writeFileSync(file, program + policy.replace("<= 5", "<= 4"));
  const bad = JSON.parse(run(gamma, ["verify", file, "--json"], 1));
  assert.equal(bad.status, "counterexample");
  assert.equal(bad.trace[1].state, "Second");
});

test("a loop and reissue after loss are reachable only from the second startup path", t => {
  const program = source.replace("machine Relay()", "machine Relay(sendIt: Bool)")
    .replace("init() => {", "init() => { if sendIt { enter Finished } else {")
    .replace("enter Sending }", "enter Sending } }")
    .replace("send Sink.inspect(timeout: 1s) enter Checking", "send Sink.put(timeout: 1s) enter Sending");
  const { input, result } = fixture(t, program);
  assert.deepEqual(result.axioms, []);
  const put = input.report.automatic.requests.find(r => r.operation === "Sink.put");
  assert.equal(put.maxSends, null);
  assert.equal(put.witness.trace[0].state, "Sending");
  assert.equal(put.reissueAfterLoss.trace[0].state, "Sending");
  assert.equal(put.reissueAfterLoss.trace.length, 2);
});


test("the largest initial batch need not have the largest total, and merged roots have no exact branch", t => {
  const body = `send Catalog.exists("first", timeout: 1s) enter First`;
  const program = batches.replace("machine Batches uses", "machine Batches(large: Bool, other: Bool) uses")
    .replace("init() => {", "init() => { if large {")
    .replace("enter First\n", "enter Second } else { if other { " + body + " } else { " + body + " } }\n")
    .replace("enter Second\n", `send Catalog.exists("six", timeout: 1s)
      send Catalog.exists("seven", timeout: 1s)
      enter Second
`);
  const { input, result } = fixture(t, program);
  assert.equal(input.report.inputCoverage.initialPaths, 3);
  const g = graph(input);
  assert.equal(g.starts.length, 2);
  const direct = g.starts.find(s => s.sends.length === 3);
  const indirect = g.starts.find(s => s.sends.length === 1);
  assert.equal(direct.label, "InitialCase_0");
  assert.equal(indirect.label, "Init_" + indirect.at);
  const [row] = input.report.automatic.requests;
  assert.equal(row.witness.trace[0].action, indirect.label);
  assert.equal(row.remaining[direct.at], 0);
  assert.equal(row.remaining[indirect.at], 4);
  assert.equal(result.requests[0].maxSends, 5);
  assert.deepEqual(result.axioms, []);
});
