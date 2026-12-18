// A separate scheduler and a fixed table of expected decisions.
// No reports, helper functions or verifier evidence are inputs.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdirSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {isDeepStrictEqual as same} from "node:util";
import {pathToFileURL} from "node:url";
import {variants} from "./variants.mjs";

const init={code:"N173",target:{catalog:"M101",filter:"Ha"},minimum:13};
const wanted={request:"N173",sky:{catalog:"M101",filter:"Ha"},minutes:13};
const changed={...wanted,sky:{catalog:"M101",filter:"M101"}};
const cases=["exact","extended","short","manual","both","neither","neighbor","wrongFilter","wrongObject","noSlot","concealed"];
const positive=new Set(["exact","extended","manual","both"]);
const modes=["direct","timeout","crash"];
const gamma=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const id="ticket-1";

// Store each input as it arrived and what the observatory actually granted.
function allocation(body,item) {
  if (item==="noSlot") return;
  const slot={...structuredClone(body),autoGuide:true,manualGuide:false};
  if (item==="extended") slot.minutes++;
  if (item==="short") slot.minutes--;
  if (item==="manual" || item==="neither") slot.autoGuide=false;
  if (item==="manual" || item==="both") slot.manualGuide=true;
  if (item==="neighbor") slot.request="N999";
  if (item==="wrongFilter" || item==="concealed") slot.sky.filter="OIII";
  if (item==="wrongObject") slot.sky.catalog="M51";
  return slot;
}

async function run(mod,dir,item,mode,firstBoot=false) {
  const {createNightPlan,nightPlanViews}=await import(pathToFileURL(mod));
  const ledger=new DatabaseSync(join(dir,"scheduler.db"));
  ledger.exec("CREATE TABLE IF NOT EXISTS calls (kind TEXT, body TEXT) STRICT;"+
    "CREATE TABLE IF NOT EXISTS slots (ticket TEXT, body TEXT) STRICT;");
  const log=(kind,body)=>ledger.prepare("INSERT INTO calls VALUES (?,?)").run(kind,JSON.stringify(body));
  const answers=[];
  function answer(key,tag) {
    const found=ledger.prepare("SELECT body FROM slots WHERE ticket=?").get(key);
    if (!found) return {tag:tag==="Granted"?"Full":"Absent"};
    const value=JSON.parse(found.body);
    if (item==="concealed") value.sky.filter="Ha"; // a lying adapter
    answers.push(value);
    return {tag,value};
  }
  const Scheduler={
    async allot(body) {
      log("allot",body);
      const slot=allocation(body,item);
      if (slot) ledger.prepare("INSERT INTO slots VALUES (?,?)").run(body.request,JSON.stringify(slot));
      if (firstBoot) process.exit(42);
      if (mode==="timeout") return {tag:"TimedOut"};
      return answer(body.request,"Granted");
    },
    async retrieve(body) {
      log("retrieve",body);
      return answer(body.request,"Located");
    }
  };
  const db=join(dir,"night.db"),steps=[];
  const client=createNightPlan({db,externals:{Scheduler},bootId:firstBoot?"original":"active",
    onTrace:({eventKind,stateTag})=>steps.push([eventKind,stateTag])});
  try {
    if (mode!=="crash" || firstBoot) client.create(id,structuredClone(init));
    const before=client.get(id).state;
    assert.equal(before.tag,"Booking");
    await client.runner.pumpUntilQuiescent(id,4);
    const state=client.get(id).state,view=nightPlanViews.v1(state);
    const calls=ledger.prepare("SELECT * FROM calls ORDER BY rowid").all().map(x=>[x.kind,JSON.parse(x.body)]);
    const slots=ledger.prepare("SELECT body FROM slots ORDER BY rowid").all().map(x=>JSON.parse(x.body));
    return {mode,item,before,steps,calls,slots,answers,state,view};
  } finally {
    await client.close();
    ledger.close();
  }
}

// Fixed expectations from the observation request and the edit key.
function check(name,t) {
  const {mode,item,calls,slots,state,view,steps}=t,direct=mode==="direct";
  const expected=name==="d"?changed:wanted;
  assert.deepEqual(calls,direct?[["allot",expected]]:[["allot",expected],["retrieve",{request:"N173"}]]);
  assert.equal(slots.length,item==="noSlot"?0:1);
  const row=slots[0];
  const visible=structuredClone(slots);
  if (item==="concealed") {
    assert.equal(row.sky.filter,"OIII");
    visible[0].sky.filter="Ha";
  }
  assert.deepEqual(t.answers,visible);
  const truthful=!!row && row.request==="N173" && row.sky.catalog==="M101" && row.sky.filter==="Ha" &&
    row.minutes>=13 && (row.autoGuide || row.manualGuide);
  assert.equal(truthful,name!=="d" && positive.has(item));
  const reported=truthful || item==="concealed";
  let result=reported;
  if (name==="a" && !direct && item==="wrongFilter") result=true;
  if (name==="b" && item==="neighbor") result=true;
  if (name==="e" && direct && ["exact","manual","both","concealed"].includes(item)) result=false;
  if (name==="f" && !direct && item==="neither") result=true;
  assert.equal(view,result?"Scheduled":"Contact the desk");
  assert.equal(state.tag,result?"Scheduled":"Investigate");
  const route=direct?[["Scheduler.allot::"+(row?"Granted":"Full"),state.tag]]:[
    ["Scheduler.allot::"+(mode==="crash"?"UncertainCrash":"TimedOut"),"Checking"],
    ["Scheduler.retrieve::"+(row?"Located":"Absent"),state.tag]
  ];
  if (mode!=="crash") route.unshift(["Init","Booking"]);
  assert.deepEqual(steps,route);
  return {name,...t,wrongWrite:!same(calls[0][1],wanted),badDecision:reported!==result,
    wrongOutcome:truthful!==result,missedGoal:positive.has(item)!==result};
}

async function sample(generated,name,base,item,mode) {
  const dir=join(base,name+"-"+item+"-"+mode);
  mkdirSync(dir);
  if (mode==="crash") {
    const r=spawnSync(process.execPath,["--disable-warning=ExperimentalWarning",import.meta.filename,"--worker",generated,dir,item],{encoding:"utf8",timeout:30000});
    assert.equal(r.status,42,r.stderr||r.error?.message);
  }
  const observed=await run(generated,dir,item,mode);
  return check(name,observed);
}

export async function audit(base) {
  const results=[];
  for (const [name,source] of Object.entries(variants())) {
    const file=join(base,name+".ts"),input=join(base,name+".gamma");
    writeFileSync(input,source,{flag:"wx"});
    execFileSync(gamma,["build",input,file,"--local"],{stdio:"pipe"});
    for (const mode of modes) for (const item of cases)
      results.push(await sample(file,name,base,item,mode));
  }
  assert.equal(results.length,231);
  return results;
}

if (import.meta.main) {
  if (process.argv[2]==="--worker") await run(process.argv[3],process.argv[4],process.argv[5],"crash",true);
  else {
    assert.ok(process.argv[2],"Give a new directory for the databases and traces");
    const base=resolve(process.argv[2]);
    mkdirSync(base);
    const results=await audit(base);
    writeFileSync(join(base,"traces.json"),JSON.stringify(results,null,2)+"\n");
    console.log(results.length+" histories saved under "+base);
  }
}
