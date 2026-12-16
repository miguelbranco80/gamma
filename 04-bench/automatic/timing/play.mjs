import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { readdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import assert from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";

const folder=resolve(process.argv[2]);
const inputs=[[100,500],[500,100],[999,999],[100,60100],[60100,100],[1,86400000],[86400000,1],[null,120],[120,null]];
function wanted(a,b) {
 if (a===null || b===null) return {result:"Manual",margin:0};
 return {result:a===b?"Tie":a<b?"Lane 1":"Lane 2",margin:Math.abs(a-b)};
}
async function run(program,readings,order){
 const answers=new Map(), errors=[];
 const store=new SqliteGammaStore({dbPath:":memory:",bootId:"one",nowMs:()=>0});
 try {
  const r=createRunner(program.finishMachine,store,{
   execEmit(){ throw Error("unexpected notification"); },
   execSend({kind,payload}){
    const lane = kind === "TimerDesk.read.left" ? 1 : kind === "TimerDesk.read.right" ? 2 : 0;
    assert.ok(lane && !answers.has(lane));
    if(payload.heat!=="H1" || payload.lane!==lane) errors.push("wrong read");
    return new Promise(finish=>answers.set(lane,()=>{
     const value=readings[payload.lane - 1];
     finish(value===null?{tag:"TimedOut"}:{tag:"Clocked",value});
    }));
   }
  });
  const observe=()=>program.finishViews.v1(r.getState("H1").state);
  r.create("H1",{heat:"H1"});
  assert.equal(observe().result,"Pending");
  const done=r.pump("H1").catch(error=>{if(error.name!=="ArithmeticError") throw error;errors.push(error.name)});
  await tick();
  assert.equal(answers.size,2);
  answers.get(order[0])();
  await tick();
  const first=observe();
  if (readings[order[0]-1]!==null && first.result!=="Pending") errors.push("early winner");
  answers.get(order[1])();
  await done;
  const observed=observe(), expected=wanted(...readings);
  if(!same(observed,expected)) errors.push("wrong result");
  return {readings,order,expected,first,observed,errors};
 } finally { store.close(); }
}
for(const file of readdirSync(folder).filter(f=>f.endsWith(".ts"))){
 const program=await import(join(folder,file)),rows=[];
 for(const readings of inputs) for(const order of [[1,2],[2,1]]) rows.push(await run(program,readings,order));
 const bad=rows.filter(r=>r.errors.length), races=rows.filter((r,i)=>i%2===0&&!same(r.observed,rows[i+1].observed));
 const name=file.slice(0,-3);
 console.log(name,rows.length,bad.length,races.length,bad[0]?.errors.join(",")??"ok");
 writeFileSync(join(folder,name+"-runs.json"),JSON.stringify({rows,bad:bad.length,races:races.length},null,2));
 if(["safe","same"].includes(name)) assert.equal(bad.length,0);
}
