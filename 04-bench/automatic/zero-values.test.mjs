// Node 24, Z3 on PATH, npm run build:compiler
// node --test 04-bench/automatic/zero-values.test.mjs
// A public caller can use Object.is before any serialization. JSON alone
// hides the sign on an accepted value, an effect or a thrown error.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const signed = -0;
const functions = `type Positive = Nat where self > 0
fn adjusted(n: Int) -> Int { n }
fn positive(n: Positive) -> Int { n }`;

async function both(t, source, before = "adjusted(n: Int) -> Int { n }", after = "adjusted(n: Int) -> Int { n + 0 }") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-signed-zero-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(source.split(before).length, 2);
  const files = [source, source.replace(before, after)].map((s, i) => {
    const file = join(dir, i + ".gamma");
    writeFileSync(file, s);
    return file;
  });
  const proof = execFileSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20000 });
  assert.equal(JSON.parse(proof).status, "proved");
  return Promise.all(files.map(async f => (await compile(gamma, f)).bindings));
}

function positiveError(e) {
  assert.equal(e.name, "RefinementError");
  assert.equal(e.typeName, "Positive");
  assert.equal(e.predicate, "Number.isSafeInteger(self) && self >= 0 && ((self > 0))");
  assert.equal(e.message, "Refinement check failed for Positive (where " + e.predicate + "): received 0");
  assert.ok(Object.is(e.value, 0), "public error.value must be positive zero");
  return true;
}

const gauge = `module Gauge
version 1
${functions}
type Reading { raw: Int, delta: Option<Int>, result: Result<Int, Int>, previous: List<Int> }
fn echo(x: Reading) -> Reading { x }
external Probe { emit sample(value: Int) }
event { Save(Int) Checked(Int) Divide(Int) Copy(Reading) Clock }
states v1 { Ready(Int) terminal Done(Int) terminal Snapshot(Reading) }
machine Gauge(baseline: Int) uses Probe {
  init() => enter Ready(baseline)
  state Ready {
    on Save(n) => { emit Probe.sample(adjusted(n)) enter Done(adjusted(n)) }
    on Checked(n) => enter Done(positive(adjusted(n)))
    on Divide(n) => enter Done(6 / adjusted(n))
    on Copy(input) => enter Snapshot(input)
    on Clock => enter Done(now)
  }
}`;

test("generated client, runner, clock and emitted values agree with later reads", async t => {
  for (const api of await both(t, gauge)) {
    const contexts = [], emitted = [];
    const client = api.createGauge({
      db: ":memory:", nowMs: () => signed,
      verifyContext(_id, ctx) { contexts.push(ctx.baseline); return true; },
      externals: { Probe: { sample(x) { emitted.push(x); } } },
    });
    try {
      const args = Object.freeze({ baseline: signed });
      for (const id of ["call", "dispatch", "clock", "error"]) {
        assert.equal(client.create(id, args).state.value, 0);
      }
      assert.equal(args.baseline, signed);
      const call = client.save("call", signed);
      const direct = client.runner.dispatch("dispatch", { kind: "Save", payload: signed });
      for (const result of [call, direct]) {
        assert.deepEqual(result.state, { tag: "Done", value: 0 });
        assert.deepEqual(result.emits, [{ kind: "Probe.sample", payload: { value: 0 } }]);
      }
      assert.deepEqual(emitted, [{ value: 0 }, { value: 0 }]);
      assert.deepEqual(client.get("call").state, call.state);
      assert.equal(client.clock("clock").state.value, 0);
      assert.ok(contexts.length && contexts.every(value => Object.is(value, 0)));
      assert.throws(() => client.checked("error", signed), positiveError);
      assert.throws(() => client.divide("error", signed),
        { name: "ArithmeticError", operator: "/", message: "Gamma / division by zero" });
      for (const bad of [NaN, Infinity, 1.5, 2 ** 53, null, "0"]) {
        assert.throws(() => client.save("error", bad), { name: "ProtocolError" });
      }
      assert.deepEqual(client.get("error").state, { tag: "Ready", value: 0 });
      assert.equal(emitted.length, 2);
    } finally { await client.close(); }
  }
});

test("nested payloads and exported helpers preserve caller ownership", async t => {
  for (const api of await both(t, gauge)) {
    const client = api.createGauge({ db: ":memory:", externals: { Probe: { sample: assert.fail } } });
    try {
      let reads = 0;
      const arg = Object.freeze({
        get raw() { reads++; return signed; },
        delta: Object.freeze({ tag: "Some", value: signed }),
        result: Object.freeze({ tag: "Err", value: signed }),
        previous: Object.freeze([signed, -7, Number.MAX_SAFE_INTEGER]),
      });
      const expected = { raw: 0, delta: { tag: "Some", value: 0 }, result: { tag: "Err", value: 0 },
        previous: [0, -7, Number.MAX_SAFE_INTEGER] };
      client.create("read", { baseline: 1 });
      assert.deepEqual(client.copy("read", arg).state.value, expected);
      assert.equal(reads, 1);
      assert.deepEqual(api.echo(arg), expected);
      assert.equal(reads, 2);
      assert.equal(arg.delta.value, signed);
      assert.equal(arg.previous[0], signed);
      assert.equal(api.adjusted(signed), 0);
      assert.equal(api.adjusted(-7), -7);
      assert.throws(() => api.positive(signed), positiveError);
      assert.throws(() => api.assertPositive(signed), positiveError);
    } finally { await client.close(); }
  }
});

const meter = `module Meter
version 1
${functions}
external Scale { send readonly read(requested: Int, timeout: Duration) -> Reading(Int) | TimedOut }
task Meter(operation: String, requested: Int) -> Int key operation uses Scale {
  let sample: Int = await Scale.read(requested, timeout: 1s) as Reading {
    Reading(v) => resume adjusted(v)
    TimedOut => retry
  }
  return if requested > 0 { positive(sample) } else { sample }
}
view v1 -> Int { Reading => -1 Returned(value) => value }`;

test("initial effects and caller events also agree without helper calls", async t => {
  const source = `module Capture
version 1
external Sink { emit seen(n: Int) }
event { Take(Int) }
states v1 { Ready terminal Saved(Int) }
machine Capture(first: Int) uses Sink {
  init() => { emit Sink.seen(first) enter Ready }
  state Ready { on Take(n) => enter Saved(n) }
}`;
  for (const [a, b] of [["seen(first)", "seen(first + 0)"], ["Saved(n)", "Saved(n + 0)"]]) {
    for (const api of await both(t, source, a, b)) {
      const emitted = [];
      const client = api.createCapture({ db: ":memory:", externals: { Sink: { seen(x) { emitted.push(x.n); } } } });
      try {
        assert.equal(client.create("log", { first: signed }).emits[0].payload.n, 0);
        assert.deepEqual(emitted, [0]);
        assert.equal(client.take("log", signed).state.value, 0);
        assert.equal(client.get("log").state.value, 0);
      } finally { await client.close(); }
    }
  }
});

test("a keyed task normalizes a live reply before validation, including the failed step", async t => {
  for (const api of await both(t, meter)) {
    const requests = [];
    const reply = Object.freeze({ tag: "Reading", value: signed });
    const service = api.openMeter({ db: ":memory:", externals: {
      Scale: { async read(req) { requests.push(req.requested); return reply; } },
    } });
    try {
      const caller = service.for("field");
      const ticket = caller.submit("A", { requested: signed });
      assert.equal(await service.step(), 1);
      assert.equal(ticket.status("v1"), 0);
      assert.equal(caller.submit("A", { requested: 0 }).status("v1"), 0);
      assert.equal(caller.resume("A").status("v1"), 0);
      const pending = caller.submit("B", { requested: 1 });
      await assert.rejects(service.step(), positiveError);
      assert.equal(pending.status("v1"), -1);
      assert.deepEqual(requests, [0, 1]);
      assert.equal(reply.value, signed);
    } finally { await service.close(); }
  }
});

test("raw generated decisions, assertions, public projections and migrations use the same integer",async t=>{
  const input=`module Saved
version 2
type Count = Nat where self <= 5
event { Finish(Count) }
states v1 { Waiting(Count) terminal Total(Count) }
states v2 { Waiting(Count) terminal Total(Count) }
migrate v1 -> v2 { Waiting(n) => Waiting(n) Total(n) => Total(n) }
machine Saved(initial: Count) {
  init() => enter Waiting(initial)
  state Waiting(n) { on Finish(x) => enter Total(x) }
}
view v1 -> Count { Waiting(n) => n Total(n) => n }
`;
  const dir=mkdtempSync(join(tmpdir(),"gamma-canonical-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"saved.gamma");
  writeFileSync(file,input);
  const {bindings:api}=await compile(gamma,file);
  const m=api.savedMachine, args=Object.freeze({initial:signed});
  assert.equal(api.assertCount(signed),0);
  assert.equal(m.extractContext(args).initial,0);
  assert.equal(m.init(args,assert.fail,signed,args).nextState.value,0);
  const state=Object.freeze({tag:"Waiting",value:signed});
  const event=Object.freeze({kind:"Finish",payload:signed,
    get attemptId() { assert.fail("read an unrelated attempt"); },
    get claimGen() { assert.fail("read an unrelated claim"); },
  });
  assert.equal(m.step(state,event,assert.fail,signed,args).nextState.value,0);
  assert.equal(api.savedViews.v1(state),0);
  assert.equal(api.migrateV1ToV2(state,args).value,0);
  assert.ok([args.initial,state.value,event.payload].every(v=>Object.is(v,-0)));
});
