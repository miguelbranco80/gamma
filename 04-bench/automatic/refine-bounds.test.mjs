// Admission is a separate question from the predicate spelling seen by a
// caller when a valid input triggers a failing internal calculation.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { RefinementError } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const closed = "self >= 1 && self <= 8";
const open = "self > 0 && self < 9";
const gauge = `module Gauge
version 1
type Level = Nat where ${closed}
type Reading { level: Level }
fn note(n: Level) -> Level { if n == 1 { 1 } else { n } }
event { Record(Reading) }
states v1 { Waiting(Reading) terminal Saved(Reading) }
machine Gauge(seed: Reading) {
  init() => enter Waiting(seed)
  state Waiting(previous) {
    on Record(current) => enter Saved(Reading { level: note(current.level) })
  }
}
view v1 -> Reading { Waiting(x) => x Saved(x) => x }`;
const edited = gauge.replace(closed, open);

function pair(t, a, b) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-bounds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return [a, b].map((text, i) => {
    const file = join(dir, i + ".gamma");
    writeFileSync(file, text);
    return file;
  });
}

function run(cmd, files, expected, ...flags) {
  const p = spawnSync(gamma, [cmd, ...files, "--json", ...flags], { encoding: "utf8", timeout: 25000 });
  assert.ifError(p.error);
  assert.equal(p.status, { compatible: 0, proved: 0, incompatible: 1, changed: 1, unverified: 2 }[expected], p.stderr + p.stdout);
  const r = JSON.parse(p.stdout);
  assert.equal(r.status, expected);
  return r;
}

test("same interval, independent helper obligation, original validators and reopened SQLite state", async t => {
  const files = pair(t, gauge, edited.replace("n == 1", "n < 2"));
  for (const order of [files, files.toReversed()]) {
    const out = order[0] + ".proof";
    run("compat", order, "compatible");
    const r = run("refine", order, "proved", "--out", out);
    assert.deepEqual(r.normalizations, ["equal integer bounds on Level"]);
    assert.deepEqual(r.obligations.map(x => x.label), ["note", "candidate decision checks for Level", "candidate view checks for Level"]);
    for (const item of r.obligations) {
      const path = join(out, item.file);
      assert.equal(hash(readFileSync(path)), item.digest);
      assert.equal(execFileSync("z3", [path], { encoding: "utf8" }).trim(), "sat\nunsat");
    }
  }
  const db = files[0] + ".sqlite";
  for (const [i, file] of files.entries()) {
    const { bindings: b } = await compile(gamma, file);
    const app = b.createGauge({ db, externals: {} });
    try {
      for (const level of [-1, -0, 0, 1, 4, 8, 9, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
        const event = () => b.gaugeMachine.protocol.event({ kind: "Record", payload: { level } });
        if ([1, 4, 8].includes(level)) assert.doesNotThrow(event);
        else assert.throws(event, RefinementError);
      }
      if (!i) app.create("sample", { seed: { level: 1 } });
      assert.deepEqual(app.get("sample").state, { tag: "Waiting", value: { level: 1 } });
      if (i) assert.deepEqual(app.record("sample", { level: 8 }).state, { tag: "Saved", value: { level: 8 } });
    } finally { await app.close(); }
  }
});

test("identical integer intervals do not excuse a different error on a reachable result field", async t => {
  for (const stored of ["Level", "Nat"]) {
    const s=gauge.replace("type Reading { level: Level }","type Reading { level: "+stored+" }\ntype Status { level: Level }")
      .replace("level: note(current.level)", "level: current.level")
      .replace(/view v1.*/, "view v1 -> Status { Waiting(x) => Status { level:x.level } Saved(x) => Status { level:x.level } }");
    const files=pair(t,s,s.replace(closed,open));
    const r=run("refine",files,stored==="Level"?"proved":"unverified");
    assert.equal(r.obligations.at(-1).label,"candidate view checks for Level");
    assert.equal(r.obligations.at(-1).status,stored==="Level"?"proved":"model");
    const errors=[];
    for (const f of files) {
      const {bindings:b}=await compile(gamma,f);
      const app=b.createGauge({db:":memory:",externals:{}});
      try {
        const create=()=>app.create("sample",{seed:{level:0}});
        const state=stored==="Nat"?create().state:{tag:"Waiting",value:{level:0}};
        if (stored==="Level") assert.throws(create,RefinementError);
        assert.throws(()=>b.gaugeViews.v1(state),e=>{
          errors.push(e.predicate);
          return e instanceof RefinementError;
        });
      } finally {await app.close();}
    }
    assert.notEqual(...errors);
  }
});

test("boundaries, primitive and nominal identity, records and migration stay distinct", t => {
  const upgrade = s => s.replace("version 1", "version 2").replace("machine Gauge",
    `states v2 { Waiting(Reading) terminal Saved(Reading) }
migrate v1 -> v2 { Waiting(x) => Waiting(x) Saved(x) => Saved(x) }
machine Gauge`);
  run("compat", pair(t, gauge, upgrade(gauge)), "compatible");
  for (const next of [
    ...["self > 1 && self < 9", "self >= 0 && self < 9", "self > 0 && self < 8",
      "self > 0 && self <= 9", "self > 0 || self < 9", "self > 0 && self < 9 && self / 2 <= 4"]
      .map(expr => gauge.replace(closed, expr)),
    edited.replace("Nat", "Int"), edited.replaceAll("Level", "Mark"), edited.replaceAll("level", "measure"),
    upgrade(edited),
  ]) {
    const files = pair(t, gauge, next);
    const c = run("compat", files, "incompatible");
    assert.ok(c.diagnostics.some(d => d.code === "E0411"));
    assert.deepEqual(run("refine", files, "unverified").proven, []);
  }
  const signed = s => gauge.replace("Nat", "Int").replace(closed, s);
  run("compat", pair(t, signed("self >= -5"), signed("-6 < self")), "compatible");
  run("compat", pair(t, signed("self <= 9007199254740991"), signed("self < 9007199254740991")), "incompatible");
});

test("a reachable helper or view failure exposes different predicates even after identical rollback", async t => {
  for (const view of [false, true]) {
    const source = view
      ? gauge.replace(/view v1.*/, "view v1 -> Level { Waiting(x) => x.level - 1 Saved(x) => x.level }")
      : gauge.replace("if n == 1 { 1 } else { n }", "n - 1");
    const files = pair(t, source, source.replace(closed, open));
    run("compat", files, "compatible");
    const r = run("refine", files, "unverified");
    assert.match(r.error, /observable refinement error/);
    const messages = [];
    for (const file of files) {
      const { bindings: b } = await compile(gamma, file);
      const app = b.createGauge({ db: ":memory:", externals: {} });
      try {
        const { state } = app.create("sample", { seed: { level: 1 } });
        const check = view ? () => b.gaugeViews.v1(state) : () => app.record("sample", { level: 1 });
        assert.throws(check, e => {
          assert.ok(e instanceof RefinementError);
          messages.push(e.message);
          return e.value === 0 && e.typeName === "Level";
        });
        assert.deepEqual(app.get("sample").state, state);
      } finally { await app.close(); }
    }
    assert.notEqual(...messages);
  }
});

test("a second validator, an executable guard or a different reply still needs its own check", t => {
  const channel = `module Queue
version 1
type Level = Nat where ${closed}
type Data { rank: Level }
external Svc { send readonly read(timeout: Duration) -> Found(Data) | TimedOut }
states v1 { Waiting terminal Done }
machine Queue uses Svc {
  init() => { send Svc.read(timeout: 1s) enter Waiting }
  state Waiting { on Svc.read::{Found | TimedOut} => enter Done }
}`;
  const next = channel.replace(closed, open);
  run("compat", pair(t, channel, next), "compatible");
  const changed = run("compat", pair(t, channel, next.replaceAll("Found", "Read")), "incompatible");
  assert.ok(changed.diagnostics.some(d => d.code === "E0412"));
  const rule = "\ncontract { enforce positive on Svc.read::Found(data) => data.rank > 1 }";
  const gated = run("refine", pair(t, channel, next + rule), "unverified");
  assert.match(gated.error, /Executable guards/);

  const extra = source => source.replace("type Data { rank: Level }",
    `fn active(n: Nat) -> Bool { n > 2 }
type Flag = Nat where active(self)
type Data { rank: Level, flag: Flag }`);
  const files = pair(t, extra(channel), extra(next).replace("n > 2", "n > 3"));
  const c = run("compat", files, "unverified");
  assert.deepEqual(c.diagnostics.map(d => d.code), ["E0417"]);
  assert.match(c.diagnostics[0].message, /active/);
  // The compatibility proof stays open. A concrete changed acceptance
  // must still be observed on the second field of the same reply.
  const {search, compatibility} = run("review", files, "changed").evidence;
  assert.equal(compatibility.status,"unverified");
  const {path, before, after, replayed, trace} = search.change;
  assert.deepEqual([path,before,after,replayed],["accepted",true,false,true]);
  assert.equal(trace.at(-1).event.payload.flag,3);
});

test("a transport-valid timeout can still fail its declared validator", async t => {
  const source = `module Queue
version 1
type Level = Nat where ${closed}
type Delay = Nat where self >= 1 && self <= 9
external Svc { send readonly read(timeout: Level) -> Found | TimedOut }
states v1 { Waiting terminal Done }
machine Queue(delay: Delay) uses Svc {
  init() => { send Svc.read(timeout: delay) enter Waiting }
  state Waiting { on Svc.read::{Found | TimedOut} => enter Done }
}`;
  const files = pair(t, source, source.replace(closed, open));
  run("compat", files, "compatible");
  assert.match(run("refine", files, "unverified").error, /observable refinement error/);
  const errors = [];
  for (const file of files) {
    const { bindings: b } = await compile(gamma, file);
    const app = b.createQueue({ db: ":memory:", externals: {} });
    try {
      assert.throws(() => app.create("sample", { delay: 9 }), e => {
        errors.push(e.predicate);
        return e instanceof RefinementError && e.typeName === "Level" && e.value === 9;
      });
    } finally { await app.close(); }
  }
  assert.notEqual(...errors);
});

test("a fresh proof discloses the remaining predicate text difference in both reports", t=>{
  const files = pair(t,gauge,edited);
  for (const args of [["--brief"],[]]) {
    const text = execFileSync(gamma,["review",...files,...args],{encoding:"utf8",timeout:90000});
    assert.match(text,/^PRESERVED/);
    assert.match(text,/Rejected inputs.*different predicate text/);
  }
});
