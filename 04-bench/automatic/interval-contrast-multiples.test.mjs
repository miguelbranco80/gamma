import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {delimiter,join} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {eventRules} from "../../compiler/bin/model/event-replay.mjs";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {intervalContrast} from "../../compiler/bin/model/interval-contrast.mjs";
import {checkedMultiples,intervalMultipleLines,intervalMultiples,multiples} from "../../compiler/bin/model/interval-contrast-multiples.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {stripped} from "./bare.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const palette=`
module Palette
version 1
type Span { floor: Nat, cap: Nat }
fn group(x: Nat) -> Nat { (x / 5) * 5 }
event { Mix { amount: Nat } }
states v1 { Pending terminal Match(Nat) terminal Missing }
machine Palette(span: Span) {
  init() => {
    if span.floor == 0 || span.floor > span.cap { enter Missing }
    else { enter Pending }
  }
  state Pending {
    on Mix(m) => {
      let level = group(m.amount)
      if level < span.floor || level > span.cap { enter Missing }
      else { enter Match(level) }
    }
  }
}
`;

async function inspect(t,source,expected) {
  const {dir,file}=fixture(t,source);
  const currentInduction=sourceFacts(gamma,file), {digest}=currentInduction;
  assert.equal(currentInduction.status,"proved",currentInduction.error);
  const evidence={currentInduction,eventRules:await eventRules(gamma,file,digest),
    remoteRules:await remoteRules(gamma,file,digest)};
  evidence.intervalContrast=await intervalContrast(gamma,file,digest,evidence);
  assert.ok(["sampled","proved"].includes(evidence.intervalContrast.status));
  const run=out=>intervalMultiples(gamma,file,digest,evidence,out);
  const report=JSON.parse(JSON.stringify(await run(dir)??null));
  assert.equal(report?.status,expected?"analyzed":"open",report?.error??report?.gaps.join(", "));
  const rows=checkedMultiples(report,digest), lines=intervalMultipleLines(report,digest);
  assert.equal(rows.length,expected?1:0);
  const [row]=rows;
  if (row) {
    assert.equal(row.availability,expected);
    const all=expected==="all", ordered=all || expected==="ordered";
    rerunProof(row,dir,["unsat","unsat",all?"unsat":"sat",ordered?"unsat":"sat","sat","unsat"]);
  }
  return {file,dir,digest,evidence,report,run,row,lines};
}

test("positive and negative ordered intervals without a multiple",async t=>{
  const signed=palette.replaceAll("Nat","Int").replace("span.floor == 0","span.cap >= 0");
  for (const source of [palette,signed]) {
    const {row,lines}=await inspect(t,source,"example");
    assert.equal(row.factor,5);
    const y=row.reached.states.at(-1).value;
    assert.equal(y,source===signed?-5:5);
    assert.deepEqual(row.reached.bounds,{low:y-4,high:y,first:y});
    assert.deepEqual(row.blocked.bounds,{low:y-4,high:y-1});
    assert.deepEqual(row.reached.inputs.slice(1),row.blocked.inputs.slice(1));
    assert.match(lines[0],/No multiple fits/);
  }
});

test("all nonterminal starts and ordered nonterminal starts have different hypotheses",async t=>{
  const guard="span.floor > span.cap", safe="span.floor > group(span.cap)";
  const strict=palette.replace("level < ","level <= ").replace(guard,"span.floor >= group(span.cap)");
  for (const source of [palette.replace(guard,safe),strict]) {
    const {row,lines}=await inspect(t,source,"all");
    assert.equal(row.blocked,undefined);
    assert.match(lines[0],/At every nonterminal start/);
  }
  const {row,lines}=await inspect(t,palette.replace(guard,"(span.floor <= span.cap && "+safe+")"),"ordered");
  assert.equal(row.blocked,undefined);
  assert.match(lines[0],/Whenever.*admit an integer/);
});

test("inductive divisibility needs every entry, and a zero sample alone supplies no factor",async t=>{
  const bypass=palette.replace("event { Mix","event { Other Mix")
    .replace("on Mix","on Other => if span.floor <= 7 && span.cap >= 7 { enter Match(7) } else { enter Missing }\n    on Mix");
  const {report}=await inspect(t,bypass);
  assert.ok(report.gaps.includes("Discarded an unproved divisor"));
  const zero=await inspect(t,palette.replace("span.floor == 0 || ",""));
  assert.ok(zero.report.gaps.includes("No nonzero sample"));
});

test("the arithmetic witness is checked independently of the transition proof",async t=>{
  const {dir,row,digest,report,run,evidence}=await inspect(t,palette,"example");
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  const shifted=script.replace("(+ (low l) (mod","(+ (low l) 1 (mod");
  const answers=execFileSync("z3",["-in","-smt2"],{input:shifted,encoding:"utf8"}).trim().split("\n");
  assert.deepEqual(answers.slice(0,2),["sat","sat"]);
  row.blocked.bounds.first=1;
  assert.deepEqual(checkedMultiples(report,digest),[]);
  evidence.intervalContrast.aligned[0].reached.inputs[0].atMs++;
  assert.equal(await run(),undefined);
});

test("strict bounds with renamed inputs and another factor",async t=>{
  const s=palette.replaceAll("5","11").replaceAll("span","band").replaceAll("floor","edge_a")
    .replaceAll("cap","edge_b").replace("level < ","level <= ").replace("level > ","level >= ");
  const {row}=await inspect(t,s,"example");
  assert.equal(row.factor,11);
  const {edgeA,edgeB}=row.blocked.inputs[0].init.band;
  assert.equal(row.blocked.bounds.low,edgeA+1);
  assert.equal(row.blocked.bounds.high,edgeB-1);
  assert.ok(row.blocked.bounds.low<=row.blocked.bounds.high);
});

test("the least eligible integer agrees with direct enumeration up to both safe limits",()=>{
  let checked=0;
  const max=BigInt(Number.MAX_SAFE_INTEGER);
  const data=[...Array.from({length:25},(_,i)=>i-12),Number(-max),Number(-max+1n),Number(-max+3n),
    Number(max-3n),Number(max-1n),Number(max)];
  for (const type of ["Int","Nat"]) for (const factor of [2,3,5,7,13,29,Number(max)])
    for (const a of [0,1]) for (const b of [0,1]) for (const x of data) for (const y of data) {
      if (Math.abs(x-y)>24) continue;
      const eligible=[];
      let first;
      for (let z=BigInt(x)+BigInt(a);z<=BigInt(y)-BigInt(b);z++) {
        if (type==="Nat" && z<0n) continue;
        eligible.push(Number(z));
        if (first===undefined && z%BigInt(factor)===0n) first=Number(z);
      }
      const row={type,factor,lower:{key:"start.x",op:a?">":">="},upper:{key:"start.y",op:b?"<":"<="}};
      const expected=!eligible.length?undefined:{low:eligible[0],high:eligible.at(-1),...first!==undefined&&{first}};
      assert.deepEqual(multiples(row,{init:{x,y}}),expected);
      checked++;
    }
  assert.equal(checked,36008);
});

// This worker uses manually chosen values, no generated prefix or
// sampled reply. Having a multiple never guarantees a later offer.
test("an actual two-read run distinguishes an empty interval from insufficient input",async t=>{
  const source=stripped("04-bench/auto-holdout/supply/app.gamma");
  const {file,row}=await inspect(t,source,"example");
  assert.deepEqual(row.blocked.bounds,{low:1,high:5});
  assert.deepEqual(row.reached.bounds,{low:1,high:6,first:6});
  assert.deepEqual(row.reached.calls,row.blocked.calls);
  const {bindings:{relocateMachine}}=await compile(gamma,file);
  for (const [minimum,maximum,space,units] of [
      [1,5,51,0],[1,6,51,6],[7,11,51,0],[7,12,51,12],[12,12,51,12],[7,12,7,0]]) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"fresh",nowMs:()=>1000});
    const calls=[];
    try {
      const worker=createRunner(relocateMachine,db,{execSend(c){
        calls.push([c.kind,c.payload.depot]);
        return c.kind==="Pool.stock"?{tag:"Counted",value:{depot:"A",crates:77,revision:"a"}}:
          {tag:"Measured",value:{depot:"B",crates:space,revision:"b"}};
      }});
      worker.create("run",{transfer:"t",order:{minimum,maximum,origin:"A",destination:"B"}});
      assert.equal(worker.getState("run").state.tag,"Counting");
      await worker.pump("run");
      await worker.pump("run");
      assert.deepEqual(calls,[["Pool.stock","A"],["Pool.space","B"]]);
      const state=worker.getState("run").state;
      assert.equal(state.tag,units?"Offered":"Stopped");
      if (units) assert.equal(state.value.move.units,units);
      else assert.equal(state.value,"too few crates");
    } finally {db.close();}
  }
});

test("a differing saved scalar is a disagreement",async t=>{
  const {run,digest}=await inspect(t,palette,"example");
  const proto=SqliteGammaStore.prototype, original=proto.dispatchEvent;
  t.mock.method(proto,"dispatchEvent",function(...args){
    const ack=original.apply(this,args);
    this.db.exec("UPDATE envelopes SET state_json=json_set(state_json,'$.value',6)");
    return ack;
  });
  const result=await run();
  assert.equal(result.status,"disagreement",result.error);
  assert.deepEqual(checkedMultiples(result,digest),[]);
});

test("an archived outgoing factor never supplies a saved-state premise",async t=>{
  const {run,digest,evidence}=await inspect(t,palette,"example");
  evidence.currentInduction.requestLimits={status:"proved",rows:[{facts:[{op:"multipleOf",factor:7}]}]};
  const report=await run();
  assert.equal(report.explored.checks,2);
  assert.equal(checkedMultiples(report,digest)[0].factor,5);
});

test("unknown and an invented universal eligibility answer do not survive",async t=>{
  const {dir,run,digest}=await inspect(t,palette,"example"), original=process.env.PATH;
  try {
    process.env.PATH=dir+delimiter+original;
    for (const [answers,status] of [["unsat unknown sat sat sat unsat","unverified"],
        ["unsat unsat unsat unsat sat unsat","disagreement"]]) {
      writeFileSync(join(dir,"z3"),"#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' "+answers+"\n",{mode:0o755});
      const result=await run();
      assert.equal(result.status,status,result.error);
      assert.deepEqual(checkedMultiples(result,digest),[]);
    }
  } finally {process.env.PATH=original;}
});

test("the full report exports both proofs for an ordered interval without a multiple", t=>{
  const {file,dir}=fixture(t,palette), out=join(dir,"audit");
  const full=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",timeout:180000});
  const r=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(r.status,"analyzed");
  const {intervalContrast:base,intervalMultiples:report,currentInduction:{digest}}=r.evidence;
  const [line]=intervalMultipleLines(report,digest);
  assert.equal(base.status,"proved");
  assert.match(line,/Match requires a multiple of 5.*No multiple fits/);
  assert(full.includes(line));
  rerunProof(base.aligned[0],join(out,"current"),["unsat","sat","unsat"]);
  rerunProof(report.rows[0],join(out,"current"),["unsat","unsat","sat","sat","sat","unsat"]);
});
