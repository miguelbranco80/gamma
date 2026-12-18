// node 04-bench/automatic/blocked-counter-sweep.mjs
// Keep the oracle independent of the projected updates and solver model.
// Each tiny program takes two to four actual steps before its exit attempt.
import assert from "node:assert/strict";
import {mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {ArithmeticError,SqliteGammaStore} from "../../runtime/src/index.ts";
import {example} from "../../compiler/bin/model/blocked-exit-evidence.mjs";
import {exitQuery} from "../../compiler/bin/model/blocked-exit-query.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {solve} from "../../compiler/bin/model/source-prefix.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const bounds={bytes:4<<20};
const literal=n=>n<0?"(0 - "+(-n)+")":String(n);

function* cases() {
  let n=0;
  for (const idle of [false,true]) for (const delta of [-41,-7,-3,-2,2,3,6,7,617,1000003])
    for (const [i,initial] of [-19,0,13].entries()) for (const hit of [true,false]) {
      const target=initial+delta*(i+2)-(hit?0:Math.sign(delta));
      n++;
      yield {initial,delta,target,start:i===1?"origin"+n:null,move:"Move"+n,idle:idle?"Idle"+n:null,
        wait:"Live"+n,end:"End"+n,slot:"value"+n,machine:"Progress"+n};
    }
}

function source({initial,delta,target,start,move,idle,wait,end,slot,machine}) {
  const limit=start?"("+start+" + "+literal(target-initial)+")":literal(target);
  const step=(delta>0?"+":"-")+" ("+(Math.abs(delta)-1)+" + 1)";
  return `module ${machine}
version 1
event { ${move} ${idle??""} }
states v1 { ${wait}(Int) terminal ${end}(Int) }
machine ${machine}(${start?start+": Int":""}) {
  init() => enter ${wait}(${start??literal(initial)})
  state ${wait}(${slot}) {
    ${idle?"on "+idle+" => stay "+wait+"("+slot+")":""}
    on ${move} => {
      if ${slot} ${delta>0?">=":"<="} ${limit} { enter ${end}(111 / (${limit} - ${slot})) }
      else { enter ${wait}(${slot} ${step}) }
    }
  }
}`;
}

function execute(db,m,{initial,delta,target,start,move,idle,wait,end,machine},shift) {
  const id=machine+"-"+shift;
  let value=initial+shift;
  const stop=target+shift;
  db.createInstance(m,id,start?{[start]:value}:{});
  const count=Math.ceil(Math.abs(stop-value)/Math.abs(delta));
  for (let i=0;i<=count;i++) {
    const state=db.getState(id).state;
    assert.deepEqual(state,{tag:wait,value},id);
    if (idle && i%2===0) assert.ok(db.dispatchEvent(m,id,{kind:idle}).accepted,id);
    const step=()=>db.dispatchEvent(m,id,{kind:move});
    if (value===stop) {
      assert.throws(step,ArithmeticError,id);
      assert.deepEqual(db.getState(id).state,state,id);
      return true;
    }
    assert.ok(step().accepted,id);
    if (i<count) value+=delta;
  }
  assert.deepEqual(db.getState(id).state,{tag:end,value:Math.trunc(111/(stop-value))},id);
  return false;
}

const root=mkdtempSync(join(tmpdir(),"gamma-counter-")),file=join(root,"one.gamma");
const db=new SqliteGammaStore({dbPath:":memory:",bootId:"trial",nowMs:()=>0});
const results=[{blocked:0,finished:0},{blocked:0,finished:0}];
let programs=0,runs=0;
try {
  for (const row of cases()) {
    writeFileSync(file,source(row));
    const {bindings,digest}=await compile(gamma,file);
    const machines=Object.values(bindings).filter(m=>m?.protocol && typeof m.step==="function");
    assert.equal(machines.length,1);
    const [m]=machines;
    const blocked=(row.target-row.initial)%row.delta===0;
    for (const offset of row.start?[0,-7,13]:[0]) {
      assert.equal(execute(db,m,row,offset),blocked,row.machine);
      runs++;
    }
    // Reuse this build for the generated check. No duplicate compile or
    // report reads. The end-to-end CLI checks live in blocked-exits.test.
    const plan=inductionPlan(gamma,file,digest,{keepGuardSource:true,keepAssignmentSource:true});
    const q=exitQuery(plan,row.wait,bounds.bytes);
    assert.equal(q.exits.length,1);
    assert.deepEqual(solve(q.script,bounds).split("\n"),
      blocked?["sat","unsat","sat","unsat","sat"]:Array(5).fill("sat"),row.machine);
    if (blocked) {
      const result=example(m,q.exits[0],q.preamble,bounds);
      assert.equal(result.synthetic.name,"ArithmeticError",row.machine);
      assert.equal(q.residues[0].modulus,Math.abs(row.delta),row.machine);
    }
    results[Number(!!row.idle)][blocked?"blocked":"finished"]++;
    programs++;
  }
  assert.deepEqual(results,[{blocked:30,finished:30},{blocked:30,finished:30}]);
  assert.equal(programs,120);
  assert.equal(runs,200);
  console.log(programs+" programs, "+runs+" SQLite runs. All 60 blocked exits proved. All 60 real exits left open.");
} finally {
  db.close();
  rmSync(root,{recursive:true,force:true});
}
