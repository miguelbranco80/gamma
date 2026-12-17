// Independent launch examples and mutations. Only the program reaches
// the analyzer. The edit manifest supplies inputs and expectations here.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {ArithmeticError,RefinementError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {proveIntervals} from "../../compiler/bin/model/launch-interval-proof.mjs";
import {launchIntervals,launchIntervalLines} from "../../compiler/bin/model/launch-intervals.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {invoke} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";
import {fixture as changedHost} from "./recovery-fixture.mjs";

const read = name=>readFileSync(join(import.meta.dirname,"../tint",name),"utf8");
const tint = read("tint.gamma"), edits = JSON.parse(read("edits.json"));
function edit(id) {
  const {from,to} = edits.find(e=>e.id===id);
  assert.equal(tint.split(from).length,2);
  return tint.replace(from,to);
}
const simple = (types,args="score: Band",init="",body="0")=>`module Colors
version 1
${types}
states v1 { terminal Done(Int) }
machine Colors(${args}) { init(${init}) => enter Done(${body}) }`;
const bounded = "type Band = Nat where self >= 1 && self <= 300";
const evidence = r=>({launchIntervals:r,currentInduction:{status:"proved",digest:r.digest},
  currentExecutions:{status:"sampled",program:{digest:r.digest}}});
const lines = r=>launchIntervalLines(evidence(r),true);
const solve = input=>execFileSync("z3",["-in","-smt2"],{input,encoding:"utf8"}).trim();

async function inspect(t,source) {
  const {file,dir} = fixture(t,source);
  const {bindings,digest} = await compile(gamma,file);
  const r = await launchIntervals(gamma,file,digest,dir);
  assert.equal(r.status,"analyzed",r.error);
  assert.equal(r.digest,digest);
  for (const row of r.rows) {
    assert.equal(row.status,"proved",row.reason);
    const text = readFileSync(join(dir,row.proof.file),"utf8");
    assert.equal(hash(text),row.proof.digest);
    assert.ok(text.startsWith("; Launch validation for "+digest+"\n"));
    assert.deepEqual(row.proof.expected,["sat","unsat","unsat"]);
    assert.deepEqual(solve(text).split("\n"),row.proof.expected);
    assert.deepEqual(row.replays,row.paths.map(path=>({path,results:row.boundaries})));
  }
  return {r,bindings,file};
}

function store(t) {
  const s = new SqliteGammaStore({dbPath:":memory:",bootId:"independent",nowMs:()=>1});
  t.after(()=>s.close());
  return s;
}

test("Tint's equivalent open bounds still admit 300. The narrowed order rejects it",async t=>{
  for (const [source,upper] of [[tint,300],[edit("9cd0f38b4784"),300],[edit("fc355028c556"),299]]) {
    const {r,bindings:{tintMachine:m}} = await inspect(t,source);
    assert.deepEqual(lines(r),["Launch validation · tolerance accepts exactly the integers 1 through "+upper+"."]);
    assert.deepEqual(r.rows[0].intervals,[[1,upper]]);
    assert.deepEqual(r.rows[0].boundaries.map(b=>[b.value,b.accepted]),[[0,false],[1,true],[upper,true],[upper+1,false]]);
    const s = store(t);
    for (const tolerance of [0,1,17,299,300,301]) {
      const id = String(tolerance);
      const create = ()=>s.createInstance(m,id,{batch:"B",tolerance});
      if (tolerance>=1 && tolerance<=upper) {
        create();
        assert.equal(s.getState(id).state.tag,"Ready");
        assert.equal(s.getContext(id).tolerance,tolerance);
      } else {
        assert.throws(create,RefinementError);
        assert.equal(s.getState(id),null);
      }
    }
  }
});

test("a signed alias chain has three islands on both nested and init-only wire paths",async t=>{
  const source = simple(`type Base = Int where self >= -8 && self <= 9
type Band = Base where self != 0 && (self < 3 || self > 6)
type Alias = Band
type Pair { head_no: Alias, tail_no: Band }`,"pair_no: Pair","last_no: Band");
  const {r,bindings:{colorsMachine:m}} = await inspect(t,source);
  assert.deepEqual(r.rows.flatMap(row=>row.paths).sort(),["init.last_no","start.pair_no.head_no","start.pair_no.tail_no"]);
  for (const row of r.rows) assert.deepEqual(row.intervals,[[-8,-1],[1,2],[7,9]]);
  for (let n=-10;n<=11;n++) {
    const input = {pairNo:{headNo:n,tailNo:1},lastNo:7};
    if ([-8,-7,-6,-5,-4,-3,-2,-1,1,2,7,8,9].includes(n)) m.protocol.arguments(input);
    else assert.throws(()=>m.protocol.arguments(input),RefinementError);
  }
});

test("a trap denies admission, while short circuit skips an overflowing operand",async t=>{
  for (const declarations of [
    "type Band = Int where self >= -2 && self <= 2 && (self == 2 || self + 9007199254740991 >= 0)",
    "fn valid(x: Int) -> Bool { let unused = 1 / (x - 1) true }\n"+
      "type Band = Int where self >= -2 && self <= 2 && valid(self)"
  ]) {
    const {r,bindings:{assertBand}} = await inspect(t,simple(declarations));
    assert.deepEqual(r.rows[0].intervals,[[-2,0],[2,2]]);
    assert.equal(r.rows[0].boundaries.find(b=>b.value===1).error,"ArithmeticError");
    assert.throws(()=>assertBand(1),ArithmeticError);
    assert.equal(assertBand(2),2);
  }
});

test("the launch argument validator can accept a value which makes init fail",async t=>{
  const source = simple(bounded,"score: Band","","1 / (score - 300)");
  const {r,bindings:{colorsMachine:m}} = await inspect(t,source);
  assert.deepEqual(lines(r),["Launch validation · score accepts exactly the integers 1 through 300."]);
  m.protocol.arguments({score:300});
  const s = store(t);
  assert.throws(()=>s.createInstance(m,"reject",{score:300}),ArithmeticError);
  assert.equal(s.getState("reject"),null);
  s.createInstance(m,"ok",{score:299});
  assert.equal(s.getState("ok").state.value,-1);
});

test("safe integer extremes and a rare sibling are checked against actual wire values",async t=>{
  const source = simple(`type Key = String where self == "branch-83"
type Low = Int where self < -10
type High = Nat where self > 12345`,"branch: Key, top: High","bottom: Low");
  const {r} = await inspect(t,source);
  assert.equal(r.example.branch,"branch-83");
  const [high,low] = r.rows;
  assert.deepEqual(high.intervals,[[12346,Number.MAX_SAFE_INTEGER]]);
  assert.deepEqual(low.intervals,[[Number.MIN_SAFE_INTEGER,-11]]);
  assert.equal(high.boundaries.at(-1).accepted,false);
  assert.equal(low.boundaries[0].accepted,false);
  assert.deepEqual(lines(r),[
    "Launch validation · top accepts exactly the safe integers ≥ 12346.",
    "Launch validation · bottom accepts exactly the safe integers ≤ -11."
  ]);
});

test("dependent fields, optional slots, empty siblings and unsupported predicates never earn an interval",async t=>{
  const run = source=>launchIntervals(gamma,fixture(t,source).file);
  const pair = bounded+"\ntype Pair { lo: Band, hi: Band }\ntype Sorted = Pair where self.lo <= self.hi";
  assert.equal(await run(simple(pair,"pair: Sorted","extra: Option<Band>")),undefined);
  assert.equal(await run(simple("type Band = Int")),undefined);
  const blank = await run(simple(bounded+'\ntype Blank = String where self != "" && self == ""',"score: Band, name: Blank"));
  assert.equal(blank.status,"unverified");
  assert.match(blank.error,/No complete validated launch example/);
  assert.deepEqual(lines(blank),[]);
  for (const type of ["Nat where self < 0",'Int where self >= 0 && "prefix" + "term" == "prefixterm"']) {
    const r = await run(simple("type Band = "+type));
    assert.equal(r.rows[0].status,"open");
    assert.deepEqual(lines(r),[]);
  }
  const many = await run(simple("type Band = Nat where "+[1,3,5,7,9,11,13].map(n=>"self == "+n).join(" || ")));
  assert.equal(many.rows[0].status,"open");
  assert.deepEqual(lines(many),[]);
});

test("forged optimizer answers cannot hide a hole or omit an admitted endpoint",t=>{
  for (const [type,next] of [[bounded+" && self != 137",301],[bounded,300]]) {
    const {file} = fixture(t,simple(type));
    const {checks:[q]} = JSON.parse(execFileSync(gamma,["__launch-plan",file]));
    const answers = [1,next].map(n=>"sat\n(objectives\n (x0 "+n+")\n)");
    answers.push("unsat\n(objectives)");
    let result;
    const run = script=>script.includes("(minimize") ? answers.shift() : (result=solve(script));
    assert.throws(()=>proveIntervals(run,q.smt),/Incomplete launch interval proof/);
    assert.equal(result,next===301 ? "sat\nunsat\nsat" : "sat\nsat\nunsat");
  }
});

test("stale evidence, missing replays and changed programs suppress the line",async t=>{
  const {r,file} = await inspect(t,tint);
  const base = JSON.parse(JSON.stringify(evidence(r)));
  assert.equal(launchIntervalLines(base).length,1);
  for (const change of [
    e=>e.currentInduction.status="contradicted",e=>e.currentInduction.digest="other",
    e=>e.currentExecutions.status="disagreement",e=>e.currentExecutions.program.digest="stale",
    (_,x)=>x.status="disagreement",(_,x)=>x.digest="other",(_,x)=>x.program.digest="other",
    (_,x)=>x.example.batch="",(_,x)=>x.scope="commit",(_,x)=>delete x.evidence,
    (_,x,row)=>row.intervals[0][1]--,(_,x,row)=>row.paths[0]="start.missing",
    (_,x,row)=>row.proof.expected.pop(),(_,x,row)=>row.proof.digest="changed",
    (_,x,row)=>row.boundaries.pop(),(_,x,row)=>row.replays[0].results[2].accepted=false
  ]) {
    const e = structuredClone(base), x = e.launchIntervals;
    change(e,x,x.rows[0]);
    assert.deepEqual(launchIntervalLines(e),[],String(change));
  }
  const stale = await launchIntervals(gamma,file,"other");
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/Changed launch projection/);
});

test("a host that silently accepts 300 after the narrowing contradicts the generated scalar check",async t=>{
  const {dir,mutate} = changedHost(t,edit("fc355028c556"));
  mutate("runtime/src/protocol.ts",'record(layout.args, args, "arguments");',
    'if ((args as {tolerance:number}).tolerance !== 300) record(layout.args, args, "arguments");');
  const probe = await import(pathToFileURL(join(dir,"compiler/bin/model/launch-intervals.mjs")));
  const r = await probe.launchIntervals(gamma,join(dir,"app.gamma"));
  assert.equal(r.status,"disagreement",r.error);
  assert.match(r.error,/Launch validation differs at start.tolerance = 300/);
  const run = invoke(dir,process.execPath,["compiler/bin/review.mjs",gamma,"app.gamma","--json"]);
  assert.equal(run.status,1,run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.status,"failed",result.error);
  assert.equal(result.error,r.error);
  assert.deepEqual(lines(r),[]);
});

test("one-file review includes the entire range and an independently runnable solver query",t=>{
  const {dir,file} = fixture(t,edit("fc355028c556"));
  const out = join(dir,"review");
  const text = execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:120000});
  const {evidence:e} = JSON.parse(readFileSync(join(out,"report.json")));
  assert.deepEqual(launchIntervalLines(e),["Launch validation · tolerance accepts exactly the integers 1 through 299."]);
  assert(text.includes(launchIntervalLines(e)[0]),text);
  const {proof} = e.launchIntervals.rows[0];
  const script = readFileSync(join(out,"current",proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  assert.equal(solve(script),"sat\nunsat\nunsat");
});
