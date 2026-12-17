// Enumerate legal durations independently of the decision checker.
// T consumes the whole timeout. B can arrive in any earlier millisecond.
// A turn has to move the due date and complete before the first alarm.
import assert from "node:assert/strict";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { timerPaths } from "../../compiler/bin/model/timer-paths.mjs";

function variant(alarm,timeout,kinds) {
  const next=i=>(i+1)%kinds.length;
  const op=i=>"Index.inspect"+i;
  const state=i=>"Checking"+i;
  const send=i=>"send "+op(i)+"(n, timeout: "+timeout+"ms)";
  const init=send(0).replace("(n,","(1,");
  const declarations=[...kinds].map((_,i)=>"  send readonly inspect"+i+"(id: Nat, timeout: Duration) -> Busy | Ready | TimedOut").join("\n");
  const states=[...kinds].map((_,i)=>state(i)+"(Nat)").join(" ");
  const handlers=[...kinds].map((kind,i)=>{
    const chosen=kind==="T"?"TimedOut":"Busy";
    const alarmDecl=i===0?" after "+alarm+"ms => Cutoff":"";
    const alarmHandler=i===0?"on Cutoff => enter Stopped":"";
    const alternate=kind==="T"?"Busy":"TimedOut";
    const target=next(i);
    const action=send(target)+" enter "+state(target)+"(n)";
    return `  state ${state(i)}(n)${alarmDecl} {
    ${alarmHandler}
    on ${op(i)}::{Ready | ${alternate}} => enter Done
    on ${op(i)}::${chosen} => { ${action} }
  }`;
  }).join("\n");
  return `module Poll
version 1
external Index {
${declarations}
}
states v1 { ${states} terminal Done terminal Stopped }
machine Poll uses Index {
  init() => { ${init} enter ${state(0)}(1) }
${handlers}
}`;
}

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const dir = mkdtempSync(join(tmpdir(),"gamma-alarm-matrix-"));
const totals = {programs:0,expected:0,observed:0,checked:0};
try {
  for (const replies of ["B","T","BB","TB","BT","TT","BTT","TBBT"])
    for (const alarm of [1,6,17,60,300]) for (const timeout of [1,4,12]) {
      const name=[replies,alarm,timeout].join("-");
      const file=join(dir,name+".gamma");
      writeFileSync(file,variant(alarm,timeout,replies));
      let elapsed=new Set([0]);
      for (const reply of replies) {
        const next=new Set();
        for (const t of elapsed) {
          if (reply==="T") next.add(t+timeout);
          else for (let ms=0;ms<timeout;ms++) next.add(t+ms);
        }
        elapsed=next;
      }
      const possible=[...elapsed].filter(t=>t>0 && t<alarm).sort((a,b)=>a-b);
      const result=await timerPaths(bin,file);
      assert.equal(result.status,"analyzed",name+" "+result.error);
      const [row]=result.timers;
      assert.equal(!!row.sample,!!possible.length,name);
      assert.equal(!!row.repeat,!!possible.length,name);
      if (row.repeat) {
        const {minMs,maxMs,edges}=row.repeat;
        assert.deepEqual([minMs,maxMs],[possible[0],possible.at(-1)],name);
        assert.equal(edges.length,replies.length,name);
        assert.equal(possible.length,maxMs-minMs+1,name);
        assert.equal(row.repeat.second.replacement.dueAtMs,row.sample.replacement.dueAtMs+maxMs,name);
      }
      totals.programs++;
      totals.expected+=Number(!!possible.length);
      totals.observed+=Number(!!row.sample);
      totals.checked+=Number(!!row.repeat);
    }
} finally { rmSync(dir,{recursive:true,force:true}); }
console.log(totals);
