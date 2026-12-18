// Independently exercise the archived non-supply applications. Only a
// committed loss and a fresh read of a terminal row can witness a value.
import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {join} from "node:path";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {same} from "../../compiler/bin/model/load.mjs";
import {controls,observer} from "./loss-history-store.mjs";

const slot={parcel:"parcel",station:"station",bay:"32",lease:"lease"};
const cue={station:"station",slot:"noon",track:"brass",seconds:55,fade:false};
const args={
  "Press.print":{order:"ticket",person:"person"},
  "Desk.return_item":{first:"first",second:"second"},
  "Calendar.claim":{operation:"job",room:"room",slot:"slot",customer:"customer"},
  "Inventory.post":{sheet:"sheet",bin:"bin"},
  "Locker.release":{parcel:slot.parcel,station:slot.station},
  "Feed.attach":{cut:"cut",english:"en",french:"fr"},
  "Playout.queue":{station:cue.station,slot:cue.slot,window:60,daytime:true,airTime:120000},
  "Press.book":{order:"order",due:100000,run:{artwork:"art",copies:100},budget:900},
  "Album.save":{request:"request",photo:"photo",compact:true}
};

async function exercise({program,operation,dir},target,mode) {
  const obs=observer(program,"job"),m=obs.machine;
  const path=join(mkdtempSync(join(dir,"history-")),"worker.sqlite");
  const trace=[],calls=[],misaligned=[],unexpected=new Error("disconnected");
  const job=structuredClone(args[operation]);
  const assigned={...slot},cut={...cue};
  if(mode==="sameValue") {
    if (operation==="Locker.release") assigned.lease=assigned.parcel;
    if (operation==="Playout.queue") cut.track=cut.slot;
  }
  let now=0,boot=0,runner,store,lost;
  const reboot=target==="held";
  const check=(name,actual,wanted)=>{
    if (!same(actual,wanted)) misaligned.push({name,actual,wanted});
    return mode==="misfiled"?wanted:actual;
  };
  async function execSend({kind,payload:q,attemptId,claimGen,timeoutMs}) {
    calls.push(kind);
    if(kind===operation && !lost){
      lost={attemptId,claimGen,tag:reboot?"UncertainCrash":"TimedOut"};
      if(reboot) throw unexpected;
      now+=timeoutMs;
      return {tag:"TimedOut"};
    }
    switch(kind) {
      case "Press.proof":return {tag:"Ready",value:"text"};
      case "Press.receipt":return target==="Badge issued"?{tag:"Found",value:"stub"}:{tag:"Missing"};
      case "Desk.return_item":return {tag:"Filed"};
      case "Calendar.check":return {tag:"Known"};
      case "Calendar.lookup":return {tag:"Empty"};
      case "Inventory.post":return {tag:target==="Recorded"?"Accepted":"Rejected"};
      case "Directory.locate":return {tag:"Assigned",value:assigned};
      case "Locker.release":return {tag:"Refused"};
      case "Locker.history":{
        if(target==="Opened") return {tag:"Found",value:{slot:check(kind,q.slot,assigned),slip:"slip"}};
        if(target==="Expired" || target==="Unavailable")return {tag:"Absent"};
        now+=timeoutMs;
        return {tag:"TimedOut"};
      }
      case "Catalog.locate.english":
      case "Catalog.locate.french":{
        // Let French arrive first. One release retires its other claim
        // when English arrives before French.
        const en=kind.endsWith("english");
        if(en) await new Promise(resolve=>setImmediate(resolve));
        const file=check(kind,q.file,en?job.english:job.french);
        return {tag:"Found",value:{file,cut:q.cut,at:en?220:200}};
      }
      case "Playout.lookup":{
        if(target!=="Queued")return {tag:"Missing"};
        return {tag:"Found",value:{...cut,station:q.station,slot:check(kind,q.slot,cut.slot)}};
      }
      case "Press.quote.pier":
      case "Press.quote.hill":return {tag:"Offered",value:{...q,ticket:q.press+"-q",cents:100,ready:60000,expires:90000}};
      case "Press.book":return {tag:"Gone"};
      case "Album.inspect":return {tag:"Image",value:{width:1200,height:900,sideways:false,transparent:false}};
      case "Album.find":
        if(target==="Ready")return {tag:"Found",value:"rendered"};
        return {tag:target==="StoppedWatching"?"Missing":"Rejected"};
      default:throw Error("Unexpected service "+kind);
    }
  }
  function open(){
    store=new SqliteGammaStore({dbPath:path,bootId:String(++boot),nowMs:()=>now,onTrace:x=>trace.push(x.eventKind)});
    obs.watch(store);
    runner=createRunner(m,store,{execSend,execEmit:()=>{}});
  }
  open();
  try {
    runner.create("job",job);
    const send=(kind,payload)=>runner.dispatch("job",{kind,payload});
    if(operation==="Inventory.post") for(const badge of ["left","right"])send("Count",{badge,bin:job.bin,units:45});
    if(operation==="Playout.queue"){
      send("Offer",{cut:{track:cut.track,seconds:55,licence:job.station,clean:true,canFade:true}});
      send("Take");
    }
    for(let round=0;round<9;round++) {
      const state=runner.getState("job").state;
      if(m.terminalTags.has(state.tag)) break;
      if(operation==="Locker.release" && state.tag==="Offered")send("Scan",{bay:assigned.bay});
      if(target==="Cancelled" && state.tag==="Tracing")send("Cancel");
      if(target==="StoppedWatching" && state.tag==="Waiting")send("Cancel");
      if(target==="Expired" && trace.at(-1)==="Locker.history::Absent")now+=4000;
      const wake=runner.wake("job");
      if(wake.kind==="Blocked")break;
      if(wake.kind==="DueAt")now=wake.dueAtMs;
      try{await runner.pump("job");}
      catch(err){
        if(err!==unexpected)throw err;
        store.close();open();
      }
    }
    const live=runner.getState("job").state;
    store.close();
    const snapshot=obs.snapshot(path);
    const result=obs.inspect(snapshot,operation,lost?.tag);
    assert.deepEqual(result.events,trace.filter(k=>k.includes("::")));
    assert.deepEqual(live,JSON.parse(snapshot.states[0].state_json));
    assert.equal(boot,reboot?2:1);
    if (lost) {
      const issued=snapshot.handed.find(x=>x.command.attemptId===lost.attemptId);
      assert.deepEqual([issued.command.kind,issued.command.claimGen],[operation,lost.claimGen]);
      if (result.terminal) controls(obs,snapshot,operation,lost.tag);
    }
    return {...result,trace,calls,mode,misaligned,target};
  } finally {if(store.db.isOpen) store.close();}
}

export async function runOthers(task) {
  const {operation,open,matched,record}=task;
  const histories=[];
  for (const question of open) {
    if (matched.has(question)) continue;
    const target=question.selector.literal;
    // Only try the more permissive case when a service returned the
    // requested fields and the machine expected different ones.
    const fallback=operation==="Feed.attach"?"misfiled":"sameValue";
    for (const mode of ["scripted",fallback]) {
      const observed=await exercise(task,target,mode);
      histories.push(observed);
      if (mode==="sameValue") {
        assert.ok(["Locker.release","Playout.queue"].includes(operation));
        assert.deepEqual(observed.misaligned,[]);
        assert.equal(observed.value.label??observed.value.prompt,target);
      }
      if (mode==="misfiled") {
        assert.equal(operation,"Feed.attach");
        assert.deepEqual(observed.misaligned,[{name:"Catalog.locate.french",actual:"en",wanted:"fr"}]);
        assert.equal(observed.value,"audit");
      }
      record(observed,mode);
      if (matched.has(question) || !observed.misaligned.length) break;
    }
  }
  return histories;
}
