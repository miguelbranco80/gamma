// Compare all timeout edges of seven terminating chains and seven cycles
// with the actual SQLite state and the independently expected send count.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdirSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {compile} from "../../compiler/bin/model/load.mjs";
import {graph,readArchive} from "./bounds/archive.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert(process.argv[2],"Pass a new output directory for the 14 TLC graphs and the results");
const root = resolve(process.argv[2]);
mkdirSync(root);
const summary=[];
for(const n of [2,3,4,5,6,7,8]) for(const cycle of [false,true]) {
  const names=Array.from({length:n},(_,i)=>"Round"+i);
  const dir=resolve(root,n+"-"+(cycle?"cycle":"stops"));
  mkdirSync(dir);
  const file=resolve(dir,"input.gamma"), out=resolve(dir,"model");
  const code=`module Matrix version 1
type Round = ${names.join(" | ")}
external Desk { send readonly check(timeout: Duration) -> Found | TimedOut }
states v1 { Waiting(Round) terminal Done terminal Stop }
machine Matrix uses Desk {
  init() => { send Desk.check(timeout: 1s) enter Waiting(Round0) }
  state Waiting(round) {
    on Desk.check::Found => enter Done
    on Desk.check::TimedOut => {
      let saved = round
      match saved {
${names.map((tag,i)=>"        "+tag+" => "+(i===n-1&&!cycle?"enter Stop":
 `{ let next = ${names[(i+1)%n]} send Desk.check(timeout: 1s) enter Waiting(next) }`)).join("\n")}
      }
    }
  }
}`;
  writeFileSync(file,code);
  execFileSync(gamma,["verify",file,"--automatic","--out",out]);
  const a=readArchive(out), g=graph(a), {automatic:aut,inputCoverage:c}=a.report;
  assert.deepEqual(c.openGuards,[]);
  assert.equal(aut.requests[0].maxSends,cycle?null:n);
  assert.equal(!!aut.fairActiveLoop,cycle);
  const {bindings:{matrixMachine:m}}=await compile(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"matrix",nowMs:()=>0});
  const claim=()=>db.claimPendingOutbox("x",0,m.protocol.command);
  const attempts=new Set();
  let pos=g.starts[0].at;
  const count=cycle?2*n+1:n;
  try {
    db.createInstance(m,"x",{});
    for(let i=0;i<count;i++){
      const tag=names[i%n];
      assert.deepEqual(db.getState("x").state,{tag:"Waiting",value:{tag}});
      assert.equal(g.vertices[pos].slots.slot_payload,tag);
      const edges=g.edges.filter(e=>e.src===pos && e.event==="Desk.check::TimedOut");
      assert.equal(edges.length,1);
      pos=edges[0].dst;
      const commands=claim();
      assert.equal(commands.length,1);
      const {attemptId,claimGen,kind}=commands[0];
      attempts.add(attemptId);
      assert.equal(kind,"Desk.check");
      db.dispatchEvent(m,"x",{kind:kind+"::TimedOut",attemptId,claimGen});
    }
    assert.equal(attempts.size,count);
    assert.equal(db.getState("x").state.tag,cycle?"Waiting":"Stop");
    assert.equal(g.vertices[pos].tag,cycle?"Waiting":"Stop");
    assert.equal(claim().length,Number(cycle));
  } finally { db.close(); }
  summary.push({n,cycle,states:c.states,edges:c.edges,claimed:attempts.size,maxSends:aut.requests[0].maxSends});
}
writeFileSync(resolve(root,"results.json"),JSON.stringify(summary,null,2)+"\n");
console.table(summary);
