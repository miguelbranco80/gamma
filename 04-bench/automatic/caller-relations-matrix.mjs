// Build the entire finite graph from actual database transitions.
// Give the verifier just ONE observed move. Even the broken variants
// preserve the same relation on that move and several more after it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync,mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { callerExits } from "../../compiler/bin/model/caller-exits.mjs";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { program } from "../../compiler/bin/model/compare.mjs";
import { advance } from "../../compiler/bin/model/decision-model.mjs";
import { liveWork } from "../../compiler/bin/model/live-work.mjs";

const bin=process.env.GAMMA??resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir=mkdtempSync(join(tmpdir(),"gamma-relations-"));
const counts={programs:0,states:0,starts:0,closed:0,later:0,immediate:0,proofs:0,covered:0,escapeLengths:[]};
const source=(to,from,minimum,gain)=>`module Rebalance
version 1
type Units = Int where self >= 0 && self <= 6
type Split { cash: Units, credit: Units }
event { ToCash ToCredit Adjust Submit }
states v1 { Review(Split) terminal Done }
machine Rebalance(due: Units) {
  init(cash: Units, credit: Units) => enter Review(Split { cash: cash, credit: credit })
  state Review(s) {
    on ToCash => {
      if s.cash < 6 && s.credit > 0 { stay Review(Split { cash: s.cash + 1, credit: s.credit - 1 }) }
      else { stay Review(s) }
    }
    on ToCredit => {
      if s.credit < 6 && s.cash > 0 { stay Review(Split { cash: s.cash - 1, credit: s.credit + 1 }) }
      else { stay Review(s) }
    }
    on Adjust => {
      if s.${from} >= ${minimum} && s.cash + s.credit < due {
        stay Review(Split { ${to}: s.${to} + ${gain}, ${from}: s.${from} - 1 })
      } else { stay Review(s) }
    }
    on Submit => { if s.cash + s.credit >= due { enter Done } else { stay Review(s) } }
  }
}`;
const key=({due,cash,credit})=>[due,cash,credit].join("/");
function distances(machine) {
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"matrix",nowMs:()=>0});
  const reverse=new Map(),states=[];
  try {
    for (let due=0;due<=6;due++) for (let cash=0;cash<=6;cash++) for (let credit=0;credit<=6;credit++) {
      const start={due,cash,credit};
      states.push(start);
      for (const kind of ["ToCash","ToCredit","Adjust","Submit"]) {
        const id=String(++counts.starts);
        db.createInstance(machine,id,start);
        assert.deepEqual(db.getState(id).state,{tag:"Review",value:{cash,credit}});
        const {state}=db.dispatchEvent(machine,id,{kind});
        const after=state.tag==="Done"?"end":key({due,...state.value});
        if (!reverse.has(after)) reverse.set(after,[]);
        reverse.get(after).push(key(start));
      }
    }
  } finally {db.close();}
  const distance=new Map([["end",0]]);
  for (const [state,n] of distance) for (const prev of reverse.get(state)??[])
    if (!distance.has(prev)) distance.set(prev,n+1);
  for (const s of states) {
    counts.states++;
    const d=distance.get(key(s));
    counts[d===undefined?"closed":d===1?"immediate":"later"]++;
    assert.equal(d===1,s.cash+s.credit>=s.due);
  }
  return {distance,states};
}

try {
  for (const [to,from,move] of [["cash","credit","ToCredit"],["credit","cash","ToCash"]])
    for (const minimum of [1,2,3]) for (const gain of [1,2]) {
      const out=join(dir,String(++counts.programs)),file=join(out,"test.gamma");
      mkdirSync(out);
      writeFileSync(file,source(to,from,minimum,gain));
      const p=await program(bin,file),waits=callerExits(p,liveWork(bin,p));
      const init={due:6,[to]:3,[from]:0};
      const path=[{init,atMs:0},{atMs:0,event:{kind:move}}];
      const before=advance(p,undefined,path[0]).frame;
      waits.observe(before,advance(p,before,path[1]).frame,path);
      const result=await waits.check(bin,file,out);
      assert.equal(result.status,"sampled",result.error);
      assert.deepEqual(result.skipped,[]);
      const [row]=result.rows;
      const {machine}=await enforcedProgram(bin,file,await enforcedProgram(bin,file));
      const {distance,states}=distances(machine);
      const length=distance.get(key(init));
      assert.equal(!!row.closed,length===undefined);
      if (!row.closed) {
        assert.equal(gain,2);
        assert.equal(length,6+minimum);
        counts.escapeLengths.push(length);
        continue;
      }
      assert.equal(gain,1);
      const {relation,proof}=row.closed;
      assert.deepEqual(relation,{a:"saved.cash",plus:"saved.credit",op:"<",b:"start.due"});
      for (const s of states) if (s.cash+s.credit<s.due) {
        assert.equal(distance.has(key(s)),false);counts.covered++;
      }
      const answers=execFileSync("z3",[join(out,proof.file)],{encoding:"utf8"}).trim().split(/\s+/);
      assert.deepEqual(answers,[...Array(7).fill("sat"),"unsat"]);
      counts.proofs++;
    }
  console.log(counts);
} finally {rmSync(dir,{recursive:true,force:true});}
