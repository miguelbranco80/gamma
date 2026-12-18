// Supplement after scoring. Replay actual paired witnesses including
// request identity, then let the independent depot finish each schedule.
import {DatabaseSync} from "node:sqlite";
import {readFileSync,mkdirSync,writeFileSync,existsSync} from "node:fs";
import {join,resolve} from "node:path";
import assert from "node:assert/strict";
import {SqliteGammaStore} from "../../../runtime/src/index.ts";
import {compile} from "../../../compiler/bin/model/load.mjs";
import {versions} from "./edits.mjs";
const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
if(!process.argv[3]) throw Error("Supply a review directory and a new replay directory");
const root=resolve(process.argv[2]),out=resolve(process.argv[3]);
mkdirSync(out);
async function run(name,version,trace,digest) {
  const file=join(root,"full","pair",name,version==="base"?"previous.gamma":"app.gamma");
  assert.equal(readFileSync(file,"utf8"),versions[version]);
  const build=await compile(gamma,file);
  assert.equal(build.digest,digest);
  const {shuttleMachine:m,shuttleViews:v}=build.bindings;
  const db=new SqliteGammaStore({dbPath:join(out,name+"-"+version+".sqlite"),bootId:"boot",nowMs:()=>0});
  const service=new DatabaseSync(join(out,name+"-"+version+"-depot.sqlite"));
  const claim=()=>{
    const [c,...more]=db.claimPendingOutbox("sample",0,m.protocol.command);
    assert.equal(more.length,0);
    return c;
  };
  const read=()=>v.v1(db.getState("sample").state);
  try {
    const {trip,initial}=trace[0].init;
    assert.ok(trace.every(x=>x.atMs===0));
    db.createInstance(m,"sample",trace[0].init);
    const q=claim();
    assert.deepEqual([q.kind,q.payload],["Depot.quote",{trip,passengers:initial}]);
    const i=trace.findIndex(x=>x.event?.kind==="Depot.quote::Offered");
    assert.ok(i>0,"Expected a quote in this witness");
    for(const {event} of trace.slice(1,i)){
      assert.equal(event.kind,"Correct");
      db.dispatchEvent(m,"sample",event);
    }
    const receipt=trace[i].event;
    assert.deepEqual([q.attemptId,q.claimGen],[receipt.attemptId,receipt.claimGen]);
    db.dispatchEvent(m,"sample",receipt);
    const c=claim();
    const before=read();
    const final=trace[i+1]?.event;
    assert.ok(!trace[i+2]);
    service.exec("CREATE TABLE receipt(trip TEXT, requested INTEGER, seats INTEGER)");
    if(c){
      assert.deepEqual([c.kind,c.payload.trip,c.payload.bus],["Depot.book",trip,receipt.payload.bus]);
      const count=c.payload.passengers;
      const tooBig=count>receipt.payload.seats;
      const actual=tooBig?null:final?.payload.passengers??count;
      service.prepare("INSERT INTO receipt VALUES(?,?,?)").run(trip,count,actual);
      const event={kind:"Depot.book::"+(tooBig?"Declined":"Confirmed"),attemptId:c.attemptId,claimGen:c.claimGen,
        ...tooBig?{}:{payload:{passengers:actual}}};
      if(final) assert.deepEqual(event,final);
      db.dispatchEvent(m,"sample",event);
    }else assert.equal(final,undefined);
    const ticket=service.prepare("SELECT * FROM receipt").get();
    assert.equal(claim(),undefined);
    return {before:before.message,request:c?.payload.passengers??null,depot:ticket?.seats??null,
      screen:read().message,shown:read().party.value??null};
  }finally{db.close();service.close();}
}
let checked=0;
for(const name of ["original","capacity","oldFit","newEcho","partial"]){
 if (!existsSync(join(root,"full","pair",name))) continue;
 const get=mode=>JSON.parse(readFileSync(join(root,mode,"pair",name,"proof","report.json"))).evidence.search;
 const {change,before,after}=get("full");
 assert.deepEqual(get("brief").change,change);
 assert.equal(change.replayed,true);
 const a=await run(name,"base",change.trace,before.digest);
 const b=await run(name,name,change.trace,after.digest);
 if(change.path==="pending[0].payload.passengers") assert.deepEqual([a.request,b.request],[change.before,change.after]);
 else if(change.path==="pending[0]") {
   assert.deepEqual(change.before,{absent:true});
   assert.deepEqual([a.request,b.request],[null,change.after.payload.passengers]);
 }
 else if(change.path==="views.v1.message") {
   const field=change.trace.at(-1).event.kind==="Depot.book::Confirmed"?"screen":"before";
   assert.deepEqual([a[field],b[field]],[change.before,change.after]);
 }
 else assert.fail("Review this new witness shape first: "+change.path);
 writeFileSync(join(out,name+".json"),JSON.stringify({change,a,b},null,2));
 console.log(name,JSON.stringify(a),JSON.stringify(b));
 checked++;
}
assert.ok(checked,"Supply a review directory with at least one compared edit");
