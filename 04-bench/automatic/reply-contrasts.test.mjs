import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {hash} from "../../compiler/bin/model/load.mjs";
import {checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {checkedReplyContrasts,replyContrasts} from "../../compiler/bin/model/reply-contrasts.mjs";
import {replyContrastLines} from "../../compiler/bin/model/reply-contrasts-text.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const transfer=read("exp12-transfer/original");
const pickup=read("auto-holdout/field/pickup/app");
const dispatch=read("auto-holdout/dispatch/dispatch");
const room=read("exp6-first-use/rooms/main");
const weak=pickup.replace("proof.slot == slot",
  "proof.slot.parcel == slot.parcel && proof.slot.station == slot.station && proof.slot.bay == slot.bay");
const quote=dispatch.replace("q.run == round.run","q.run.artwork == round.run.artwork");
const archive=x=>JSON.parse(JSON.stringify(x));
const last=x=>x.example.inputs.at(-1).event;
const variation=(row,k)=>row.changes.find(c=>c.field===k).run;

async function examine(t,source) {
  const {file}=fixture(t,source), remote=archive(await remoteRules(gamma,file));
  const {digest}=remote;
  assert.ok(checkedRemoteRules(remote,digest).length,remote.error);
  const run=()=>replyContrasts(gamma,file,digest,remote);
  const result=archive(await run());
  assert.ok(["sampled","unobserved"].includes(result.status),result.error);
  const rows=checkedReplyContrasts(result,digest,remote);
  assert.equal(rows.length,result.rows.length);
  function invalid(edit) {
    const {evidence,...copy}=structuredClone(result);
    edit(copy.rows);
    const changed={...copy,evidence:hash(JSON.stringify(copy))};
    assert.deepEqual(checkedReplyContrasts(changed,digest,remote),[]);
    assert.deepEqual(replyContrastLines(changed,digest,remote),[]);
  }
  const text=replyContrastLines(result,digest,remote).join("\n");
  return {rows,result,text,invalid,run};
}

test("the same job can admit four different order fields on both the hold and its lookup",async t=>{
  const {rows,text,invalid}=await examine(t,transfer.replace("permit.order == order","permit.order.job == order.job"));
  assert.deepEqual(rows.map(r=>r.event),["Fleet.hold::Issued","Fleet.lookup::Found"]);
  for (const r of rows) {
    const {inputs,source,prior}=r.base.example;
    const order=source.readonly?prior.value:source.payload.order;
    assert.deepEqual(last(r.base).payload.order,order);
    assert.deepEqual(r.kept.toSorted(),["input.order.bikes","input.order.dock","input.order.revision","input.order.van"]);
    for (const key of Object.keys(order)) {
      const x=variation(r,"input.order."+key).example, expected=structuredClone(inputs);
      assert.deepEqual(x.source,source);
      const changed=x.inputs.at(-1).event.payload.order[key];
      assert.notEqual(changed,order[key]);
      expected.at(-1).event.payload.order[key]=changed;
      assert.deepEqual(x.inputs,expected);
      assert.equal(x.state.value.status,key==="job"?"Call dispatch":"Held");
    }
  }
  assert.match(text,/input.order matched saved → next.status = "Held"/);
  invalid(([r])=>r.changes=r.changes.filter(c=>c.field!=="input.order.job"));
  invalid(([r])=>last(variation(r,"input.order.revision")).payload.order.bikes++);
  invalid(([r])=>r.changes[0].run.example.source.payload.order.job="other");
  assert.deepEqual((await examine(t,transfer)).rows,[]);
});

test("a different lease keeps the exit, but a changed payload in the host is detected even then",async t=>{
  const {rows,run}=await examine(t,weak);
  assert.deepEqual(rows.map(r=>r.event),["Locker.release::Released","Locker.history::Found"]);
  for (const r of rows) {
    assert.deepEqual(r.kept,["input.slot.lease"]);
    assert.deepEqual(r.other.toSorted(),["input.slot.bay","input.slot.parcel","input.slot.station"]);
    assert.deepEqual(variation(r,r.kept[0]).example.state,r.base.example.state);
    assert.equal(r.base.example.state.tag,"Opened");
    for (const k of r.other) assert.equal(variation(r,k).example.state.tag,"Refer");
  }
  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(machine,id,event,...rest) {
    if (event.kind==="Locker.release::Released" && event.payload.slot.lease.endsWith("x")) {
      event=structuredClone(event);
      event.payload.slot.lease="unobserved";
      changed++;
    }
    return dispatch.call(this,machine,id,event,...rest);
  });
  const result=await run();
  assert.equal(changed,1);
  assert.equal(result.status,"disagreement",result.error);
});

test("a renamed reply leaf is compared to the live read and an enforced exchange blocks its variation",async t=>{
  const renamed=pickup.replace("slot.station == station && ","")
    .replace("type Slot { parcel: String, station:","type Slot { parcel: String, branch:");
  const {rows:[r],invalid}=await examine(t,renamed);
  assert.equal(r.prompt.against,"request.station");
  const x=variation(r,"input.branch");
  assert.notEqual(last(x).payload.branch,x.example.source.payload.station);
  assert.equal(x.example.state.tag,"Offered");
  assert.equal(x.example.state.value.slot.branch,last(x).payload.branch);
  assert.equal(variation(r,"input.parcel").example.state.tag,"Refer");
  invalid(([r])=>r.prompt.against="request.parcel");
  const guarded=await examine(t,renamed+
    "\ncontract { enforce own on Directory.locate::Assigned(id, place, slot) => slot.branch == place }\n");
  assert.deepEqual(guarded.rows,[]);
  assert.ok(guarded.result.gaps.includes("ContractError"));
  const ambiguous=renamed.replace("machine Pickup(parcel: String, station: String)",
    "machine Pickup(parcel: String, station: String, zone: String)")
    .replace("locate(parcel: String, station: String,","locate(parcel: String, station: String, zone: String,")
    .replace("locate(parcel, station, timeout:","locate(parcel, station, zone, timeout:");
  assert.deepEqual((await examine(t,ambiguous)).rows,[]);
});

test("a new copy count reaches the actual booking adapter only after the selection alarm",async t=>{
  const {rows,text,invalid,run}=await examine(t,quote.replace("r.order == order && ",""));
  const r=rows.find(r=>r.event.includes("::Offered")), receipt=rows.find(r=>r.event.endsWith("::Reserved"));
  const copies=variation(r,"input.run.copies"), art=variation(r,"input.run.artwork");
  assert.deepEqual(copies.example.source,r.base.example.source);
  assert.notEqual(copies.example.source.payload.run.copies,last(copies).payload.run.copies);
  assert.equal(copies.after.sent[0].kind,"Press.book");
  assert.deepEqual(copies.after.sent[0].payload.quote,last(copies).payload);
  assert.equal(copies.after.sent[0].atMs,10000);
  assert.deepEqual(art.after.input,copies.after.input);
  assert.equal(art.after.state.tag,"NoOffer");
  assert.deepEqual(art.after.sent,[]);
  assert.match(text,/then Select .*Booking · sent Press.book/);
  const order=variation(receipt,"input.order");
  assert.notEqual(last(order).payload.order,order.example.source.payload.order);
  assert.equal(order.example.state.tag,"Reserved");
  for (const k of ["input.ticket","input.press"])
    assert.equal(variation(receipt,k).example.state.tag,"CheckWithPress");
  invalid(rows=>rows.find(r=>r.base.after).base.after.sent[0].atMs++);
  invalid(rows=>rows.find(r=>r.base.after).base.after.fired.status="Cancelled");

  const proto=SqliteGammaStore.prototype, dispatch=proto.dispatchEvent;
  let changed=0;
  t.mock.method(proto,"dispatchEvent",function(...args) {
    const result=dispatch.apply(this,args);
    if (args[2].kind==="Select") {
      const row=this.db.prepare("SELECT payload_json FROM outbox WHERE kind='Press.book'").get();
      const q=row && JSON.parse(row.payload_json);
      if (q?.quote.run.copies===last(copies).payload.run.copies) {
        q.quote.run.copies=copies.example.source.payload.run.copies;
        changed+=this.db.prepare("UPDATE outbox SET payload_json=? WHERE kind='Press.book'").run(JSON.stringify(q)).changes;
      }
    }
    return result;
  });
  const result=await run();
  assert.equal(changed,1);
  assert.equal(result.status,"disagreement",result.error);
});

test("equal and different scalar replies produce opposite results when the guard is reversed",async t=>{
  for (const reversed of [false,true]) {
    const {rows,text}=await examine(t,reversed?room.replace("owner == operation","owner != operation"):room);
    assert.equal(rows.length,2);
    for (const r of rows) {
      const changed=variation(r,"input");
      assert.equal(last(r.base).payload,r.base.example.context.operation);
      assert.deepEqual(changed.example.source,r.base.example.source);
      assert.equal(r.base.example.state.value.status,reversed?"Conflict":"Booked");
      assert.equal(changed.example.state.value.status,reversed?"Booked":"Conflict");
    }
    assert.match(text,/reply matched start.operation/);
  }
});

test("the review distinguishes a shared exit from equal saved values",t=>{
  const {file,dir}=fixture(t,transfer.replace("permit.order == order","permit.order.job == order.job"));
  const out=join(dir,"review"), full=execFileSync(gamma,["review",file,"--out",out],
    {encoding:"utf8",maxBuffer:16<<20});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  for (const view of [full,decisionLines(report).join(" ")]) {
    const body=view.replace(/\s+/g," ");
    assert.match(body,/Changing input.order.job → next.status = "Call dispatch"/);
    assert.match(body,/Same exit after changing dock, van, bikes or revision in input.order/);
  }
  assert.match(brief(report),/SQLite · Fleet.hold::Issued · changing only input.order.dock kept next.status = "Held"/);
  delete report.evidence.remoteRules;
  assert.doesNotMatch(brief(report),/changing only input.order.dock/);
  assert.doesNotMatch(decisionLines(report).join(" "),/Same exit after changing/);
});
