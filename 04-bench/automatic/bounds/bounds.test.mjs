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
