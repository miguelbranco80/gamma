import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import test from "node:test";
import {compile} from "../../compiler/bin/model/load.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {requestEchoes,checkedEchoes,echoLines} from "../../compiler/bin/model/request-echoes.mjs";
import {createRunner,SqliteGammaStore,ContractError} from "../../runtime/src/index.ts";
import {fixture,gamma} from "./choice-cases.mjs";

const read=(label,name="app")=>readFileSync(resolve(import.meta.dirname,"../auto-holdout",label,name+".gamma"),"utf8");
async function check(t,source) {
  const {file,dir}=fixture(t,source);
  const {bindings,digest}=await compile(gamma,file);
  const report=await requestEchoes(gamma,file,digest,dir);
  assert.equal(report?.status,"analyzed",report?.error);
  const artifact=join(dir,report.proof.file);
  const again=execFileSync("z3",[artifact],{encoding:"utf8",timeout:10000});
  assert.deepEqual(again.trim().split(/\s+/),report.proof.expected);
  const copy=structuredClone(report);
  assert.deepEqual(checkedEchoes(copy,digest,dir),report.rows);
  assert.deepEqual(checkedEchoes(copy,"another",dir),[]);
  assert.deepEqual(echoLines(copy,"another"),[]);
  const text=echoLines(copy,digest).join("\n");
  copy.rows[0].event="Another.answer::Found";
  assert.deepEqual(checkedEchoes(copy,digest,dir),[]);
  writeFileSync(artifact,"(check-sat)");
  assert.deepEqual(checkedEchoes(report,digest,dir),[]);
  const machine=Object.entries(bindings).find(([k])=>k.endsWith("Machine"))[1];
  return {machine,rows:report.rows,text};
}

// The service either returns the exact requested field or a different,
// type-correct one. Inspect the real handoff, independent of the solver.
async function replay(machine,args,send,run,observe=s=>s.tag) {
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"boot",nowMs:()=>0});
  const runner=createRunner(machine,store,{execSend:send,execEmit:assert.fail});
  try {
    runner.create("one",args);
    await run(async()=>runner.pump("one"),(kind,payload)=>runner.dispatch("one",{kind,payload}));
    return observe(runner.getState("one").state);
  } finally {store.close();}
}

test("Captions requires a different file even if the other lane answered first",async t=>{
  const base=read("field/subtitle");
  const edit=base.replace("locate.french(cut, french,","locate.french(cut, english,");
  const guarded=edit+"\ncontract { enforce file_echo on Catalog.locate.french::Found(c, file, cue) => cue.file == file }";
  for (const source of [base,edit,guarded]) {
    const {machine,rows,text}=await check(t,source);
    assert.equal(!!text,source!==base);
    if (source!==base) assert.match(text,/requested file equals start.english.*must equal start.french.*must differ/);
    if (source===guarded) assert.match(text,/rules out/);
    const selected=rows.filter(r=>r.event==="Catalog.locate.french::Found" && r.field==="file" &&
      ["Checking","Queued"].includes(r.to));
    assert.deepEqual(selected.map(r=>r.to),["Checking","Queued"]);
    for (const row of selected) {
      assert.equal(row.result,source===base?"same":"different");
      assert.equal(row.admission,source===guarded?"unreachable":undefined);
      if (source!==base) assert.deepEqual([row.source,row.requires],["start.english","start.french"]);
    }
    for (const first of ["english","french"]) for (const echo of [true,false]) {
      const args={english:"en",french:"fr",cut:"clip"};
      const trial=replay(machine,args,async ({kind,payload:q})=>{
        const lane=kind.split(".").at(-1);
        assert.ok(["english","french"].includes(lane));
        if (lane!==first) await new Promise(r=>setImmediate(r));
        assert.equal(q.file,lane==="english" || source!==base?"en":"fr");
        const file=lane==="english" || echo?q.file:q.file==="en"?"fr":"en";
        return {tag:"Found",value:{file,cut:q.cut,at:20}};
      },pump=>pump());
      if (source===guarded && !echo) await assert.rejects(trial,ContractError);
      else assert.equal(await trial,(source===base)===echo?"Queued":"Held");
    }
  }
});

test("Pickup can accept an echoed wrong lease when parcel and lease have the same value",async t=>{
  const base=read("field/pickup"),edit=base.replace("history(slot,","history(slot with { lease: parcel },");
  const guarded=edit+"\ncontract { enforce slot_echo on Locker.history::Found(q, answer) => answer.slot == q }";
  for (const source of [base,edit,guarded]) {
    const {machine,rows,text}=await check(t,source);
    assert.equal(!!text,source!==base);
    if (source!==base) assert.match(text,/start.parcel and saved.lease to have the same value/);
    const row=rows.find(r=>r.event==="Locker.history::Found" && r.to==="Opened" && r.field==="slot.lease");
    assert.equal(row.result,source===base?"same":"onlyIfEqual");
    assert.equal(row.admission,source===guarded?"same":undefined);
    if (source!==base) assert.deepEqual([row.source,row.requires],["start.parcel","saved.lease"]);
    for (const shared of [true,false]) for (const echo of [true,false]) {
      const args={parcel:"item",station:"desk"};
      const slot={...args,lease:shared?args.parcel:"pass",bay:"12"};
      const trial=replay(machine,args,async ({kind,payload:q})=>{
        if (kind==="Directory.locate") return {tag:"Assigned",value:slot};
        if (kind==="Locker.release") return {tag:"TimedOut"};
        assert.equal(kind,"Locker.history");
        assert.deepEqual(q.slot,{...slot,lease:source===base?slot.lease:args.parcel});
        return {tag:"Found",value:{slot:echo?q.slot:slot,slip:"ok"}};
      },async(pump,send)=>{await pump();send("Scan",{bay:slot.bay});await pump();await pump();});
      if (source===guarded && !shared && !echo) await assert.rejects(trial,ContractError);
      else assert.equal(await trial,source===base || shared || !echo?"Opened":"Refer");
    }
  }
});

test("Radio distinguishes the saved track from the saved slot while making the lookup",async t=>{
  const base=read("radio"),edit=base.replace("lookup(station, slot,","lookup(station, expected.track,");
  const guarded=edit+"\ncontract { enforce slot_echo on Playout.lookup::Found(s, q, answer) => answer.slot == q }";
  for (const source of [base,edit,guarded]) {
    const {machine,rows,text}=await check(t,source);
    assert.equal(!!text,source!==base);
    if (source!==base) assert.match(text,/saved.track and saved.slot to have the same value/);
    const row=rows.find(r=>r.event==="Playout.lookup::Found" && r.to==="Scheduled" && r.field==="slot");
    assert.equal(row.result,source===base?"same":"onlyIfEqual");
    assert.equal(row.admission,source===guarded?"same":undefined);
    if (source!==base) assert.deepEqual([row.source,row.requires],["saved.track","saved.slot"]);
    for (const shared of [true,false]) for (const echo of [true,false]) {
      const args={station:"air",slot:"noon",window:60,daytime:true,airTime:5000};
      const cut={track:shared?args.slot:"brass",seconds:55,licence:"*",clean:true,canFade:false};
      const trial=replay(machine,args,async ({kind,payload:q})=>{
        if (kind==="Playout.queue") return {tag:"TimedOut"};
        assert.equal(kind,"Playout.lookup");
        assert.deepEqual(q,{station:args.station,slot:source===base?args.slot:cut.track});
        return {tag:"Found",value:{station:q.station,slot:echo?q.slot:args.slot,track:cut.track,seconds:55,fade:false}};
      },async(pump,send)=>{send("Offer",{cut});send("Take");await pump();await pump();});
      if (source===guarded && !shared && !echo) await assert.rejects(trial,ContractError);
      else assert.equal(await trial,source===base || shared || !echo?"Scheduled":"Investigate");
    }
  }
});
const probe=(swap,extra="")=>`module ArchiveClient
version 1
type Notice { mark_id: String }
event { Swap }
external Archive {
  send readonly query(mark_id: String, timeout: Duration) -> Returned(Notice) | TimedOut
}
states v1 {
  Waiting(String)
  terminal Matching
  terminal Mismatch
}
machine ArchiveClient(first: String, second: String) uses Archive {
  init() => {
    if first == second { enter Mismatch }
    else {
      send Archive.query(first, timeout: 1s)
      ${extra}
      enter Waiting(first)
    }
  }
  state Waiting(expected) {
    on Swap => { ${swap} }
    on Archive.query::Returned(reply) => {
      if reply.mark_id == expected { enter Matching }
      else { enter Mismatch }
    }
    on Archive.query::TimedOut => { enter Mismatch }
  }
}`;

test("following an arbitrary live request covers stays, replacements and simultaneous siblings",async t=>{
  const issue="send Archive.query(second, timeout: 1s)";
  for (const [swap,extra,status,handoffs,fast,slow] of [
    ["stay Waiting(expected)","","same",["a"],"Matching","Matching"],
    ["stay Waiting(second)","","onlyIfEqual",["a"],"Mismatch","Mismatch"],
    [issue+" enter Waiting(second)","","same",["b"],"Matching","Matching"],
    [issue+" stay Waiting(second)","","open",["a","b"],"Mismatch","Matching"],
    ["stay Waiting(expected)",issue,"open",["a","b"],"Matching","Mismatch"]
  ]) {
    const {machine,rows}=await check(t,probe(swap,extra));
    const row=rows.find(r=>r.to==="Matching");
    assert.equal(row.field,"markId");
    assert.equal(row.result,status,swap);
    for (const delay of [false,true]) {
      const sent=[];
      const tag=await replay(machine,{first:"a",second:"b"},async ({kind,payload})=>{
        assert.equal(kind,"Archive.query");
        sent.push(payload.markId);
        if (delay && payload.markId==="a") await new Promise(r=>setImmediate(r));
        return {tag:"Returned",value:{markId:payload.markId}};
      },async(pump,dispatch)=>{dispatch("Swap");await pump();});
      assert.deepEqual(sent,handoffs);
      assert.equal(tag,delay?slow:fast);
    }
  }
});

test("similar suffixes alone create no promise and mixed builds produce no evidence",async t=>{
  const source=probe("stay Waiting(expected)");
  const {file}=fixture(t,source.replace("query(mark_id:","query(other:"));
  assert.equal(await requestEchoes(gamma,file),undefined);
  const report=await requestEchoes(gamma,file,"stale");
  assert.equal(report.status,"unverified");
  assert.deepEqual(checkedEchoes(report,"stale"),[]);
});

test("Crates rejects every mismatch in one version but only the opposite depot in another",async t=>{
  const base=read("supply");
  const edit=base.replace("stock.depot != order.origin","stock.depot == order.destination");
  const guarded=edit+"\ncontract { enforce depot_echo on Pool.stock::Counted(q, stock) => stock.depot == q }";
  for (const source of [base,edit,guarded]) {
    const {machine,rows,text}=await check(t,source);
    const stock=rows.filter(r=>r.event==="Pool.stock::Counted" && r.field==="depot");
    const refusal=stock.find(r=>r.to==="Stopped");
    assert.equal(refusal.result,"different");
    assert.equal(refusal.source,"start.order.origin");
    assert.equal(refusal.requires,source===base?undefined:"start.order.destination");
    assert.equal(refusal.admission,source===guarded?"unreachable":undefined);
    assert.equal(!!text,source!==base);
    const proceed=stock.find(r=>r.to==="Measuring");
    assert.equal(proceed.result,source===base?"same":"open");
    assert.equal(proceed.admission,source===guarded?"same":undefined);
    const order={origin:"Rigi",destination:"Aare",minimum:12,maximum:48};
    for (const depot of [order.origin,order.destination,"Other"]) {
      const trial=replay(machine,{transfer:"one",order},async ({kind,payload})=>{
        assert.equal(kind,"Pool.stock");
        assert.deepEqual(payload,{depot:order.origin});
        return {tag:"Counted",value:{depot,crates:50,revision:"2"}};
      },pump=>pump());
      if (source===guarded && depot!==order.origin) await assert.rejects(trial,ContractError);
      else assert.equal(await trial,depot===order.origin || source===edit && depot==="Other"?"Measuring":"Stopped");
    }
  }
});

test("Captions can ignore the cut on either lane without ignoring the file",async t=>{
  const original=read("field/subtitle");
  const edited=original.replace("cue.cut == cut && ","");
  for (const source of [original,edited]) {
    const {machine,rows,text}=await check(t,source);
    const fixed=rows.filter(r=>r.exitChange==="excluded");
    assert.equal(fixed.length,source===edited?8:0);
    assert.ok(fixed.every(r=>r.field==="cut"));
    assert.equal(!!text,source===edited);
    for (const lane of ["english","french"]) for (const alter of ["none","cut","file"]) {
      const args={english:"en",french:"fr",cut:"clip"};
      const tag=await replay(machine,args,async ({kind,payload})=>{
        assert.deepEqual(payload,{file:args[kind.split(".").at(-1)],cut:args.cut});
        const reply={...payload,at:20};
        if (kind.endsWith(lane) && alter!=="none") reply[alter]="other";
        return {tag:"Found",value:reply};
      },pump=>pump());
      assert.equal(tag,alter==="none" || source===edited && alter==="cut"?"Queued":"Held");
    }
  }
});

test("a station or lease can be irrelevant to all exits of one Pickup handler",async t=>{
  const base=read("field/pickup");
  const station=base.replace("slot.station == station && ","");
  const lease=base.replace("proof.slot == slot",
    "proof.slot.parcel == slot.parcel && proof.slot.station == slot.station && proof.slot.bay == slot.bay");
  for (const source of [base,station,lease]) {
    const {machine,rows,text}=await check(t,source);
    const fixed=rows.filter(r=>r.exitChange==="excluded");
    assert.equal(fixed.length,source===base?0:2);
    assert.ok(fixed.every(r=>r.field===(source===station?"station":"slot.lease")));
    assert.equal(!!text,source!==base);
    for (const alter of ["none","station","lease","bay"]) {
      const args={parcel:"pkg",station:"desk"};
      const slot={...args,bay:"1",lease:"pass"};
      const tag=await replay(machine,args,async ({kind,payload})=>{
        if (kind==="Directory.locate")
          return {tag:"Assigned",value:alter==="station"?{...slot,station:"other"}:slot};
        if (kind==="Locker.release") return {tag:"TimedOut"};
        assert.equal(kind,"Locker.history");
        assert.deepEqual(payload.slot,slot);
        const returned=alter==="none"?slot:{...slot,[alter]:"other"};
        return {tag:"Found",value:{slot:returned,slip:"ok"}};
      },async(pump,send)=>{
        await pump();
        if (alter!=="station") {send("Scan",{bay:"1"});await pump();await pump();}
      });
      if (alter==="station") assert.equal(tag,source===station?"Offered":"Refer");
      else assert.equal(tag,alter==="none" || source===lease && alter==="lease"?"Opened":"Refer");
    }
  }
});

test("a Radio reply can select Scheduled with the same track but another station or slot",async t=>{
  const base=read("radio"),edit=base.replace("actual == expected","actual.track == expected.track");
  for (const source of [base,edit]) {
    const {machine,rows,text}=await check(t,source);
    const fixed=rows.filter(r=>r.exitChange==="excluded");
    assert.equal(fixed.length,source===edit?4:0);
    assert.equal(!!text,source===edit);
    for (const alter of ["none","slot","station","track"]) {
      const args={station:"air",slot:"noon",window:60,daytime:true,airTime:5000};
      const cut={track:"brass",seconds:55,licence:"*",clean:true,canFade:false};
      const tag=await replay(machine,args,async ({kind,payload})=>{
        if (kind==="Playout.queue") return {tag:"TimedOut"};
        assert.deepEqual(payload,{station:args.station,slot:args.slot});
        const cue={...payload,track:cut.track,seconds:55,fade:false};
        if (alter!=="none") cue[alter]="other";
        return {tag:"Found",value:cue};
      },async(pump,send)=>{send("Offer",{cut});send("Take");await pump();await pump();});
      assert.equal(tag,alter==="none" || source===edit && alter!=="track"?"Scheduled":"Investigate");
    }
  }
});

test("PrintDesk stores different quotes even when only the clock selects an exit",async t=>{
  const base=read("dispatch","dispatch");
  const {machine,rows,text}=await check(t,base);
  assert.equal(rows.length,12);
  assert.ok(rows.every(r=>r.result==="open" && r.exitChange==="excluded"));
  assert.equal(text,"");
  const args={order:"order",due:100000,run:{artwork:"art",copies:100},budget:900};
  for (const artwork of ["art","other"]) {
    const state=await replay(machine,args,async ({kind,payload})=>{
      assert.ok(kind.startsWith("Press.quote."));
      assert.deepEqual(payload.run,args.run);
      const quote={...payload,ticket:payload.press+"-q",cents:100,ready:60000,expires:90000};
      if (kind.endsWith("pier")) quote.run={...quote.run,artwork};
      return {tag:"Offered",value:quote};
    },pump=>pump(),s=>s);
    assert.equal(state.tag,"Collecting");
    assert.equal(state.value.pier.value.run.artwork,artwork);
    assert.equal(state.value.hill.value.run.artwork,"art");
  }
});

test("same-tag entry can cancel the only answer able to take an exit",async t=>{
  const base=read("field/subtitle");
  const original="stay Checking(w with { other: Some(en.at) })";
  const entry=original.replace("stay","enter");
  const edit=base.replace(original,entry);
  const restored=base.replace(original,"send Catalog.locate.french(cut, french, timeout: 8s) "+entry);
  for (const source of [base,edit,restored]) {
    const {machine,rows,text}=await check(t,source);
    const impossible=rows.filter(r=>r.result==="unreachable");
    assert.equal(impossible.length,source===edit?4:0);
    assert.ok(impossible.every(r=>r.event==="Catalog.locate.french::Found" &&
      (r.route===2 || r.route===3) && r.exitChange==="unreachable"));
    assert.equal(!!text,source===edit);
    const calls=[];
    const result=await replay(machine,{english:"en",french:"fr",cut:"film"},async ({kind,payload})=>{
      calls.push(kind);
      if (kind.endsWith("french")) await new Promise(r=>setImmediate(r));
      return {tag:"Found",value:{...payload,at:20}};
    },async pump=>{await pump();if(source===restored) await pump();});
    assert.equal(calls.length,source===restored?3:2);
    assert.equal(result,source===edit?"Checking":"Queued");
  }
});

test("a matching reply consumes one request, a sibling or a new issue still permits a second reply",async t=>{
  const send="send Archive.query(code, timeout: 1s)";
  for (const schedule of ["single","sibling","replacement"]) {
    const source=`module ArchiveClient
version 1
type Notice { mark: String }
external Archive {
  send readonly query(mark: String, timeout: Duration) -> Returned(Notice) | TimedOut
}
states v1 {
  Waiting(Option<String>)
  terminal Matching
  terminal Mismatch
}
machine ArchiveClient(code: String) uses Archive {
  init() => {
    ${send}
    ${schedule==="sibling"?send:""}
    enter Waiting(None)
  }
  state Waiting(previous) {
    on Archive.query::Returned(reply) => {
      match previous {
        None => {
          ${schedule==="replacement"?send:""}
          stay Waiting(Some(reply.mark))
        }
        Some(first) => {
          if reply.mark == code { enter Matching }
          else { enter Mismatch }
        }
      }
    }
    on Archive.query::TimedOut => { enter Mismatch }
  }
}`;
    const {machine,rows}=await check(t,source);
    assert.equal(rows.find(r=>r.to==="Matching").result,schedule==="single"?"unreachable":"same");
    for (const answer of ["x","y"]) {
      let calls=0;
      const result=await replay(machine,{code:"x"},async()=>{
        calls++;
        return {tag:"Returned",value:{mark:calls===1?"x":answer}};
      },async pump=>{await pump();await pump();});
      assert.equal(calls,schedule==="single"?1:2);
      assert.equal(result,schedule==="single"?"Waiting":answer==="x"?"Matching":"Mismatch");
    }
  }
});

test("batch counts admit a replacement or an overcounting handler",async t=>{
  const send="send Archive.query(code, timeout: 1s)";
  for (const schedule of ["two","three","replacement","overcount"]) {
    const source=`module MultiRead
version 1
type Notice { mark: String }
external Archive {
  send readonly query(mark: String, timeout: Duration) -> Returned(Notice) | TimedOut
}
states v1 {
  Waiting(Nat)
  terminal Complete
  terminal Failed
}
machine MultiRead(code: String) uses Archive {
  init() => {
    ${send}
    ${send}
    ${schedule==="three"?send:""}
    enter Waiting(0)
  }
  state Waiting(count) {
    on Archive.query::Returned(reply) => {
      if reply.mark != code { enter Failed }
      else {
        if count >= 2 { enter Complete }
        else {
          ${schedule==="replacement"?send:""}
          stay Waiting(count + ${schedule==="overcount"?2:1})
        }
      }
    }
    on Archive.query::TimedOut => { enter Failed }
  }
}`;
    const {machine,rows}=await check(t,source);
    assert.equal(rows.find(r=>r.to==="Complete").result,schedule==="two"?"unreachable":"same");
    const result=await replay(machine,{code:"x"},async ({payload})=>({tag:"Returned",value:payload}),
      async pump=>{await pump();await pump();});
    assert.equal(result,schedule==="two"?"Waiting":"Complete");
  }
});

test("the short review can explain a mismatch without assuming a file naming policy",t=>{
  const source=read("field/subtitle").replace("locate.french(cut, french,","locate.french(cut, english,");
  const {file,dir}=fixture(t,source),out=join(dir,"case");
  const text=execFileSync(gamma,["review",file,"--out",out,"--brief"],{encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  const e=report.evidence,digest=e.currentExecutions.program.digest;
  assert.equal(report.status,"analyzed");
  const phrase=/Catalog\.locate\.french::Found → Queued .*sent file = start\.english\. Requires a different file = start\.french\./;
  assert.match(text,phrase);
  assert.match(brief(report),phrase);
  const proof=e.requestEchoes.proof;
  assert.equal(proof.file,"request-echoes.smt2");
  const current=join(out,"current");
  assert.equal(checkedEchoes(e.requestEchoes,digest,current).length,16);
  const replay=execFileSync("z3",[join(current,proof.file)],{encoding:"utf8"});
  assert.deepEqual(replay.trim().split(/\s+/),proof.expected);
  for (const mutate of [
    e=>e.currentExecutions.program.ignoredEnforcements=true,
    e=>e.currentAnswers.digest="old",
    e=>e.currentInduction.digest="later",
    e=>e.requestEchoes.rows.pop(),
    e=>e.requestEchoes.proof.expected.pop(),
    e=>delete e.requestEchoes,
  ]) {
    const clone=structuredClone(report);
    mutate(clone.evidence);
    assert.doesNotMatch(brief(clone),phrase);
  }
});
