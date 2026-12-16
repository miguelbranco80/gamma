import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { inductionChanges, printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const state = (r,tag) => r.states.find(s => s.tag === tag);
const rules = (r,target) => r.prerequisites.find(x => x.target === target)?.facts ?? [];
const bound = (facts,a,op) => facts.find(f => f.a === a && f.op === op && !f.plus && typeof f.b === "number")?.b;
const render = r => { const lines = []; printInduction(r,line => lines.push(line)); return lines.join("\n"); };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-interval-"));
  t.after(() => rmSync(dir,{ recursive:true, force:true }));
  const file = join(dir,"source.gamma");
  function prove(source, save = false) {
    writeFileSync(file,source);
    const r = sourceFacts(gamma,file,save ? dir : undefined);
    assert.equal(r.status,"proved",r.error);
    assert.ok(r.stats.checks <= 40000 && r.stats.guesses <= 8000 && r.stats.rounds <= 128);
    assert.ok(r.stats.thresholds.objectives <= 256 && r.stats.prerequisites.guesses <= 6000);
    return r;
  }
  // The examples use ordinary generated programs and public SQLite
  // transitions. No symbolic terms or candidate model values enter here.
  async function execute() {
    const { bindings } = await compile(gamma,file);
    const m = Object.values(bindings).find(v => v?.protocol && v?.step);
    const s = new SqliteGammaStore({dbPath:":memory:",bootId:"check",nowMs:()=>0});
    t.after(() => s.close());
    let n = 0;
    return (args,...events) => {
      const id = "run-" + ++n;
      s.createInstance(m,id,args);
      for (const [kind,payload] of events) assert.equal(s.dispatchEvent(m,id,{kind,payload}).accepted,true);
      return s.getState(id).state;
    };
  }
  return { prove,execute,dir };
}

const scan = `module Scan
version 1
event { Record(Result<Option<Int>,Int>) }
states v1 { Open terminal Accepted(Int) terminal Bad(Int) terminal Wait }
machine Scan(target:Int) {
  init() => enter Open
  state Open {
    on Record(raw) => match raw {
      Err(code) => if code == -3 { enter Bad(17) } else { enter Wait }
      Ok(data) => match data {
        None => enter Wait
        Some(stock) => if stock == target && target > 2912 { enter Accepted(stock) } else { enter Wait }
      }
    }
  }
}`;

test("the selected payload inherits 2913 despite an unrelated 17, and Err is exactly -3",async t => {
  const { prove,execute,dir } = setup(t);
  const r = prove(scan,true), ok = rules(r,"Accepted"), err = rules(r,"Bad");
  for (const k of ["start.target","input.#Ok.#Some"]) assert.equal(bound(ok,k,">="),2913);
  assert.equal(bound(state(r,"Accepted").facts,"saved",">="),2913);
  assert.deepEqual([">=","<="].map(op => bound(err,"input.#Err",op)),[-3,-3]);
  assert.ok(!err.some(f => f.a.includes("#Ok.")));
  assert.match(render(r),/Record.Err = -3/);
  assert.doesNotMatch(render(r),/#|≥ 18\b/);
  const run = await execute();
  for (const target of [2912,2913]) {
    const result = run({target},["Record",{tag:"Ok",value:{tag:"Some",value:target}}]);
    assert.equal(result.tag,target === 2913 ? "Accepted" : "Wait");
  }
  for (const value of [-4,-3,-2]) assert.equal(run({target:2913},["Record",{tag:"Err",value}]).tag,
    value === -3 ? "Bad" : "Wait");
  const script = readFileSync(join(dir,r.proof.file),"utf8");
  assert.equal(hash(script),r.proof.digest);
  function check(input) {
    const z = spawnSync("z3",["-in","-smt2"],{input,encoding:"utf8",timeout:10000});
    assert.equal(z.status,0,z.stderr);
    return z.stdout.trim().split(/\r?\n/);
  }
  assert.doesNotMatch(script,/minimize|maximize|get-objectives/);
  assert.deepEqual(check(script),["sat","unsat"]);
  assert.deepEqual(check(script.replaceAll(" 2913)"," 2914)")),["sat","sat"]);
  const weaker = prove(scan.replace("target > 2912","target >= 2912"));
  assert.ok(inductionChanges(r,weaker).some(c => c.kind === "prerequisite" && c.fact.b === 2913));
});

const gate = `module Gate
version 1
event { Try(Int) }
states v1 { Open terminal Pass(Int) terminal Failed }
machine Gate() {
  init() => enter Open
  state Open { on Try(n) => if TEST { enter Pass(n) } else { enter Failed } }
}`;

test("signed, shifted and safe-integer endpoints agree with the boundary and its failing neighbor",async t => {
  const {prove,execute} = setup(t);
  for (const [test,op,n,d] of [
    ["n + 17 > 2912",">=",2896,-1],
    ["n > -2912",">=",-2911,-1],
    ["n < -2000000000000","<=",-2000000000001,1],
    ["9007199254740990 < n",">=",Number.MAX_SAFE_INTEGER,-1],
    ["n < -9007199254740990","<=",Number.MIN_SAFE_INTEGER,1],
  ]) {
    const r = prove(gate.replace("TEST",test));
    assert.equal(bound(state(r,"Pass").facts,"saved",op),n,test);
    assert.equal(bound(rules(r,"Pass"),"input",op),n,test);
    const run = await execute();
    assert.deepEqual(run({},["Try",n]),{tag:"Pass",value:n});
    assert.equal(run({},["Try",n+d]).tag,"Failed");
  }
  const both = prove(gate.replace("TEST","n > 2912").replace("enter Failed",
    "if n == -7 { enter Pass(n) } else { enter Failed }"));
  assert.equal(bound(state(both,"Pass").facts,"saved",">="),-7);
  assert.equal(bound(rules(both,"Pass"),"input",">="),-7);
  assert.deepEqual((await execute())({},["Try",-7]),{tag:"Pass",value:-7});
});

const band = `module Band
version 1
event { Offer { low:Int, high:Int } Confirm Close }
states v1 {
  Waiting Quoted { lower:Int, upper:Int } Holding { floor:Int, cap:Int }
  terminal Accepted(Int) terminal Inverted terminal Failed(Int)
}
machine Band() {
  init() => enter Waiting
  state Waiting {
    on Offer(x) => if x.low > 2912 && x.high > x.low {
      enter Quoted { lower:x.low, upper:x.high }
    } else { enter Failed(17) }
    ignore Confirm
    ignore Close
  }
  state Quoted(q) {
    ignore Offer
    on Confirm => enter Holding { floor:q.lower, cap:q.upper }
    ignore Close
  }
  state Holding(h) {
    ignore Offer
    ignore Confirm
    on Close => if h.floor >= h.cap { enter Inverted } else { enter Accepted(h.cap + 17) }
  }
}`;

test("an order survives a field rename and a later shift, but a faulty stay invalidates both",async t => {
  const {prove,execute} = setup(t);
  const r = prove(band);
  assert.ok(state(r,"Inverted").excluded);
  const holding = state(r,"Holding").facts;
  assert.ok(holding.some(f => f.a === "saved.floor" && f.op === "<" && f.b === "saved.cap"));
  assert.equal(bound(state(r,"Accepted").facts,"saved",">="),2931);
  assert.match(render(r),/floor is less than cap/);
  const offer = ["Offer",{low:2913,high:2914}];
  assert.deepEqual((await execute())({},offer,["Confirm"],["Close"]),{tag:"Accepted",value:2931});
  const weak = prove(band.replace("x.high > x.low","x.high >= x.low"));
  assert.ok(!state(weak,"Inverted").excluded);
  assert.ok(state(weak,"Holding").facts.some(f => f.op === "<=" && f.b === "saved.cap"));
  const broken = prove(band.replace("state Holding(h) {\n    ignore Offer",
    "state Holding(h) {\n    on Offer(x) => stay Holding { floor:x.low, cap:x.high }"));
  assert.ok(!state(broken,"Inverted").excluded);
  assert.notEqual(bound(state(broken,"Accepted").facts,"saved",">="),2931);
  const run = await execute();
  for (const high of [0,1]) {
    const end = run({},offer,["Confirm"],["Offer",{low:0,high}],["Close"]);
    assert.deepEqual(end,high ? {tag:"Accepted",value:18} : {tag:"Inverted"});
  }
});

test("a total can imply minima absent from every literal in the source", async t => {
  const {prove,execute} = setup(t);
  const r = prove(gate.replace("Try(Int)","Try { cash:Int, reduced:Int }").replace("Pass(n)","Pass(n.cash)")
    .replace("TEST","n.cash + n.reduced >= 123456789 && n.cash <= 60000000 && n.reduced <= 70000000"));
  const fs = rules(r,"Pass");
  assert.equal(bound(fs,"input.cash",">="),53456789);
  assert.equal(bound(fs,"input.reduced",">="),63456789);
  assert.ok(fs.some(f => f.plus && f.op === ">=" && f.b === 123456789));
  const run = await execute();
  for (const cash of [53456789,60000000]) for (const short of [0,1])
    assert.equal(run({},["Try",{cash,reduced:123456789-cash-short}]).tag,short ? "Failed" : "Pass");
});

test("a 2,912-attempt bound needs no unrolling, and a reset loses it",t => {
  const {prove,dir} = setup(t);
  writeFileSync(join(dir,"approval.gamma"),stripped("04-bench/exp2-payout/approval.gamma"));
  const src = stripped("04-bench/exp2-payout/payout.gamma").replace("attempts >= 5","attempts >= 2912");
  const ok = prove(src), reset = prove(src.replace("p.attempts + 1","1"));
  for (const method of ["Bank.bank_payout","Bank.bank_lookup"]) {
    assert.equal(ok.requests.find(x => x.operation === method).upperBound,2912);
    assert.equal(reset.requests.find(x => x.operation === method).upperBound,null);
  }
});

test("a provable endpoint may be unreachable, and exceeded probe budgets are visible",async t => {
  const {prove,execute} = setup(t);
  const r = prove(gate.replace("event { Try(Int) }","type Big = Int where self > 4000\nevent { Try(Big) }")
    .replace("TEST","n > 2912"));
  assert.equal(bound(rules(r,"Pass"),"input",">="),2913);
  const run = await execute();
  assert.throws(()=>run({},["Try",2913]));
  assert.equal(run({},["Try",4001]).tag,"Pass");
  assert.ok(r.limits.some(x => x.includes("loose")));
  const many = Array.from({length:13},(_,i) => "f"+i);
  const wide = gate.replace("Try(Int)","Try { " + many.map(n => n+":Int").join(",") + " }")
    .replace("Pass(n)","Pass(n.f0)").replace("TEST",many.map(n => "n."+n+" > 2912").join(" && "));
  const crowded = prove(wide);
  assert.ok(crowded.stats.thresholds.skipped > 0);
  assert.ok(crowded.stats.prerequisites.skipped > 0);
  assert.match(render(crowded),/numeric probes were omitted/);
  assert.match(render(crowded),/prerequisites reached the search limit/);
  const skippedArm = prove(wide.replace("enter Failed","enter Pass(n.f0)"));
  assert.ok(skippedArm.stats.thresholds.skipped > 0);
  assert.equal(bound(state(skippedArm,"Pass").facts,"saved",">="),undefined);
  const zero = Object.fromEntries(many.map(n => [n,0]));
  assert.deepEqual((await execute())({},["Try",zero]),{tag:"Pass",value:0});
});

// A finite independent check of the generated decisions and displayed
// inequalities. In this controlled domain the endpoint is also attained.
test("signed shifts and two-term totals agree with independent SQLite neighborhoods", async t => {
  const {prove,execute} = setup(t);
  const around = x => Array.from({length:17},(_,i) => x + i - 8);
  let runs = 0, checks = 0;
  async function sweep(source,samples,takes,expected) {
    const r = prove(source), run = await execute();
    const pass = rules(r,"Pass");
    for (const [field,op,n] of expected) {
      assert.equal(bound(pass,field,op),n);
      assert.ok(samples.some(x => takes(x) && (field === "input" ? x : x[field.slice(6)]) === n));
    }
    for (const x of samples) {
      const end = run({},["Try",x]);
      runs++;
      assert.equal(end.tag,takes(x) ? "Pass" : "Failed");
      const at = k => typeof k === "number" ? k : k === "saved" ? end.value : k === "input" ? x : x[k.slice(6)];
      for (const f of [...rules(r,end.tag),...state(r,end.tag).facts]) {
        const a = at(f.a) + (f.plus ? at(f.plus) : 0), b = at(f.b);
        assert.ok(Number.isSafeInteger(a) && Number.isSafeInteger(b));
        assert.ok({"<":a<b,">":a>b,">=":a>=b,"<=":a<=b,"==":a===b,"!=":a!==b}[f.op]);
        checks++;
      }
    }
  }
  for (const n of [2912,-2912,0,12,1000000000000,-1000000000000]) {
    for (const delta of [17,-17]) for (const op of [">","<"]) {
      const expression = delta > 0 ? "n + 17" : "n - 17";
      const endpoint = n - delta + (op === ">" ? 1 : -1);
      await sweep(gate.replace("TEST",expression + " " + op + " " + n),around(endpoint),
        x => op === ">" ? x + delta > n : x + delta < n,[["input",op+"=",endpoint]]);
    }
    const high = n - 537, cap = 550;
    const pair = gate.replace("Try(Int)","Try { cash:Int, reduced:Int }").replace("Pass(n)","Pass(n.cash)")
      .replace("TEST","n.cash + n.reduced >= " + n + " && n.cash <= " + high + " && n.reduced <= " + cap);
    const samples = around(high-6).flatMap(cash => around(cap-6).map(reduced => ({cash,reduced})));
    await sweep(pair,samples,({cash,reduced}) => cash + reduced >= n && cash <= high && reduced <= cap,
      [["input.cash",">=",n-cap],["input.reduced",">=",n-high]]);
  }
  assert.equal(runs,2142);
  assert.ok(checks >= 5664);
});
