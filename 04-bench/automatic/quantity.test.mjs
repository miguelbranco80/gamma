import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {delimiter,join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "@gamma/runtime";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {quantities,checkedQuantities} from "../../compiler/bin/model/quantity.mjs";
import {quantityCertificate,limits} from "../../compiler/bin/model/quantity-proof.mjs";
import {greatest,auditComparison} from "../../compiler/bin/model/quantity-runs.mjs";
import {quantityLines} from "../../compiler/bin/model/quantity-text.mjs";
import {remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";
import {programs} from "../exp12-transfer/edits.mjs";
import {fixture,gamma,rerunProof} from "./choice-cases.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const transfers=programs(read("../exp12-transfer/original.gamma"));
const original=transfers[0].source;
const depot=read("../auto-holdout/supply/app.gamma");

async function inspect(t,source) {
  const {file,dir}=fixture(t,source);
  const plan=inductionPlan(gamma,file), {digest}=plan;
  const e={remoteRules:await remoteRules(gamma,file,digest)};
  const run=out=>quantities(gamma,file,digest,e,out);
  e.quantities=await run(dir);
  assert.equal(e.quantities?.status,"proved",e.quantities?.error);
  const rows=checkedQuantities(JSON.parse(JSON.stringify(e)),digest);
  assert.equal(rows.length,1);
  const [row]=rows;
  rerunProof(row,dir,["sat","sat","unsat","unsat"]);
  return {file,dir,plan,digest,e,run,row};
}

// Independent expectations enumerate the possibilities rather than
// deriving the answer by evaluating the program's minimum expression.
function expect(id,target,s) {
  const feasible=Array.from({length:target},(_,i)=>i+1)
    .filter(n=>n<=s.ready && s.ready-n>=s.floor+(id==="m15"?1:0))
    .filter(n=>id==="m08" || n<=s.spaces)
    .filter(n=>id!=="m09" || n===target);
  return feasible.at(-1)??null;
}

function actual(m,start,payload) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>30});
  try {
    db.createInstance(m,"van",start);
    const [c]=db.claimPendingOutbox("van",30,m.protocol.command);
    assert.equal(c.kind,"Fleet.inspect");
    assert.deepEqual(c.payload,{dock:start.dock,van:start.van});
    const r=db.dispatchEvent(m,"van",{kind:"Fleet.inspect::Open",
      attemptId:c.attemptId,claimGen:c.claimGen,payload});
    assert.ok(r.accepted);
    const state=db.getState("van").state;
    if (state.tag==="Finished") {
      assert.deepEqual(state.value,{bikes:0,code:"",status:"No capacity"});
      return null;
    }
    assert.equal(state.tag,"Scanning");
    assert.equal(state.value.deadline,90030);
    return state.value.order.bikes;
  } finally {db.close();}
}

for (const {id,source} of transfers) test(id+" · largest positive offer, including a refusal",async t=>{
  const {row:{claim,trials},file}=await inspect(t,source);
  const {machine}=await enforcedProgram(gamma,file);
  const tests=trials.map(t=>({...auditComparison(claim,t),key:t.key}));
  assert.ok(tests.some(x=>x.key==="input.spaces" && x.from===4 && x.to===0 &&
    x.before===4 && x.after===(id==="m08"?4:null)));
  assert.equal(claim.upper.length,id==="m08"?2:3);
  assert.deepEqual(claim.lower,id==="m09"?{key:"start.target"}:undefined);
  const stock=claim.upper.find(x=>x.key==="input.ready");
  assert.equal(stock.minus,"input.floor");
  assert.equal(stock.offset??0,id==="m15"?1:0);
  for (const target of [1,4,24]) {
    const start={job:"run",dock:"Lake",van:"V3",target};
    for (const [ready,floor,spaces] of [[2,4,8],[3,3,9],[4,3,1],[5,1,2],[12,7,0],[41,2,24],
      [Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER-2,24]]) {
      const input={ready,floor,spaces,revision:9}, n=expect(id,target,input);
      assert.equal(greatest(claim,{start,input}),n);
      assert.equal(actual(machine,start,input),n);
    }
  }
});

function refute(plan,c) {
  const {script}=quantityCertificate(plan,c);
  assert.equal(solve(script,limits).split("\n").at(-1),"sat");
}

test("an extra condition, a missing limit or a too-small offer refutes exactness",async t=>{
  const {plan,row:{claim:c}}=await inspect(t,original);
  refute(plan,{...c,lower:{key:"start.target"}});
  refute(plan,{...c,upper:c.upper.filter(x=>x.key!=="input.spaces")});
  refute(plan,{...c,upper:c.upper.map(x=>x.minus?{...x,offset:1}:x)});
  refute(plan,{...c,field:"saved.order.revision"});
  // A constant quantity of one on all positive outcomes satisfies all
  // three upper bounds, so an upper-bound check alone would pass.
  for (const [i,source] of [original.replace("bikes: bikes, revision:","bikes: 1, revision:"),
      original.replace("if bikes == 0","if bikes < target"),
      original.replace("if a < b","if a > b")].entries()) {
    assert.notEqual(source,original);
    const {file}=fixture(t,source);
    const p=inductionPlan(gamma,file);
    refute(p,c);
    if (!i) {
      const n=actual((await enforcedProgram(gamma,file)).machine,
        {job:"run",dock:"D",van:"V",target:4},{ready:9,floor:2,spaces:6,revision:8});
      assert.equal(n,1);
    }
  }
});

test("rounding, a minimum and a matching report all constrain the depot",async t=>{
  const {plan,row:{claim:c,trials}}=await inspect(t,depot);
  assert.equal(c.factor,6);
  assert.deepEqual(c.lower,{key:"start.order.minimum"});
  assert.deepEqual(c.filters,[["input.depot","start.order.destination"]]);
  refute(plan,{...c,filters:[]});
  refute(plan,{...c,factor:1});
  refute(plan,{...c,lower:{key:"start.order.minimum",strict:true}});
  assert.ok(trials.some(t=>t.key==="input.crates" && auditComparison(c,t).after===12));
  let cases=0;
  for (let minimum=1;minimum<=13;minimum++) for (let maximum=minimum;maximum<=17;maximum++) {
    for (let stock=6;stock<=23;stock++) for (let free=0;free<=17;free++) {
      const vars={start:{order:{destination:"B",minimum,maximum}},saved:{crates:stock},
        input:{depot:"B",crates:free}};
      let result=null;
      for (let n=minimum;n<=maximum;n++) if (stock-n>=8 && n<=free && n%6===0) result=n;
      assert.equal(greatest(c,vars),result);
      vars.input.depot="C";
      assert.equal(greatest(c,vars),null);
      cases+=2;
    }
  }
  assert.equal(cases,92664);
});

test("a changed SQLite reply fails the comparison, an unknown solver withholds it",async t=>{
  const {run,dir}=await inspect(t,original);
  const dispatch=SqliteGammaStore.prototype.dispatchEvent;
  let changed=0;
  const mock=t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(machine,id,event,...rest){
    if (event.kind==="Fleet.inspect::Open") {
      changed++;
      event={...event,payload:{...event.payload,spaces:0}};
    }
    return dispatch.call(this,machine,id,event,...rest);
  });
  const failed=await run();
  mock.mock.restore();
  assert.ok(changed);
  assert.equal(failed?.status,"disagreement",failed?.error);
  const path=process.env.PATH;
  writeFileSync(join(dir,"z3"),"#!/bin/sh\ncat >/dev/null\necho unknown\n",{mode:0o755});
  try {
    process.env.PATH=dir+delimiter+path;
    const absent=await run();
    assert.equal(absent?.status,"open",absent?.error);
    assert.equal(absent.rows.length,0);
    assert.ok(absent.gaps.some(x=>x.includes("Unknown")));
  } finally {process.env.PATH=path;}
});

test("only linked, intact evidence gives a quantity in the command line views",t=>{
  const {file,dir}=fixture(t,transfers.find(p=>p.id==="m08").source);
  const out=join(dir,"audit");
  const text=execFileSync(gamma,["review",file,"--out",out],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  const e=report.evidence,d=e.currentInduction.digest;
  const [row]=checkedQuantities(e,d);
  assert.deepEqual(checkedQuantities(e,d+"changed"),[]);
  rerunProof(row,join(out,"current"),["sat","sat","unsat","unsat"]);
  for (const view of [text,brief(report),decisionLines(report).join(" ")]) {
    const line=view.replace(/\s+/g," ");
    assert.match(line,/largest order.bikes no greater than input.ready − input.floor and start.target\./);
    assert.match(line,/Only input.spaces changed, from 4 to 0. Same Scanning record/);
  }
  for (const invalidate of [
    x=>x.quantities.rows[0].trials[0].before.state.value.order.bikes++,
    x=>x.quantities.rows[0].claim.upper.pop(),
    x=>x.quantities.rows[0].proof.digest="stale",
    x=>delete x.remoteRules]) {
    const copy=structuredClone(e);
    invalidate(copy);
    assert.deepEqual(quantityLines(copy,d),[]);
  }
});

function actualDepot(m,stock,free) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    db.createInstance(m,"lot",{transfer:"X",order:{minimum:1,maximum:24,origin:"A",destination:"B"}});
    for (const [kind,depot,crates] of [["Pool.stock::Counted","A",stock],["Pool.space::Measured","B",free]]) {
      const [c]=db.claimPendingOutbox("lot",0,m.protocol.command);
      assert.equal(kind.split("::")[0],c.kind);
      const r=db.dispatchEvent(m,"lot",{kind,attemptId:c.attemptId,claimGen:c.claimGen,
        payload:{crates,depot,revision:"R"}});
      assert.ok(r.accepted);
    }
    const state=db.getState("lot").state;
    if (state.tag==="Stopped") {
      assert.equal(state.value,"too few crates");
      return null;
    }
    assert.equal(state.tag,"Offered");
    return state.value.move.units;
  } finally {db.close();}
}

test("a stock threshold can still leave zero crates and rounding can exceed capacity",async t=>{
  const {plan:p,row:{claim:baseline},file}=await inspect(t,depot);
  const gate=await inspect(t,depot.replace("{ stock - 8 }","{ stock }"));
  const round=await inspect(t,depot.replace("(available / 6)","((available + 3) / 6)"));
  const g=gate.row.claim,r=round.row.claim;
  assert.deepEqual(g.gates,[{key:"saved.crates",above:8}]);
  assert.equal(g.upper.find(u=>u.key==="saved.crates").offset,undefined);
  assert.equal(r.extra,3);
  refute(p,g);
  refute(p,r);
  refute(gate.plan,baseline);
  refute(gate.plan,{...g,gates:[]});
  refute(round.plan,baseline);
  refute(round.plan,{...r,extra:2});
  const a=quantityLines(round.e,round.digest,true).join(" ");
  assert.match(a,/up to 3 above the smallest/);
  assert.match(a,/Only input.crates changed, from 24 to 21. Same Offered record with move.units = 24/);
  assert.match(quantityLines(gate.e,gate.digest).join(" "),/saved.crates > 8/);
  for (const [path,expected] of [[file,[null,null,18]],[gate.file,[null,12,18]],[round.file,[null,6,24]]]) {
    const {machine}=await enforcedProgram(gamma,path);
    assert.deepEqual([actualDepot(machine,8,24),actualDepot(machine,12,24),actualDepot(machine,32,21)],expected);
  }
});
