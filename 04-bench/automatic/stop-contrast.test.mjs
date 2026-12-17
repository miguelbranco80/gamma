import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {createRunner,SqliteGammaStore} from "../../runtime/src/index.ts";
import {callerActions} from "../../compiler/bin/model/caller-action-run.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile} from "../../compiler/bin/model/load.mjs";
import {stopContrast,checkedStopContrasts} from "../../compiler/bin/model/stop-contrast.mjs";
import {stopContrastLines} from "../../compiler/bin/model/stop-contrast-text.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
// The display deliberately acknowledges only the local view.
const viewer=`module Viewer
version 1
event { Upload Close { note: String } }
external Shelf {
  send add(key: String, timeout: Duration) -> Saved | TimedOut | UncertainCrash
}
states v1 { Open Sending terminal Closed(String) }
machine Viewer(key: String) uses Shelf {
  init() => enter Open
  state Open {
    on Upload => {
      send Shelf.add(key, timeout: 1s)
      enter Sending
    }
    on Close(c) => enter Closed("View closed")
  }
  state Sending {
    ignore Upload
    on Close(c) => enter Closed("View closed")
    on Shelf.add::{Saved | TimedOut | UncertainCrash} => enter Closed("View closed")
  }
}
view v1 -> String {
  Open => "New"
  Sending => "Loading"
  Closed(answer) => answer
}
`;
const different=viewer.replace('ignore Upload\n    on Close(c) => enter Closed("View closed")',
  'ignore Upload\n    on Close(c) => enter Closed("Upload started")');
const timed=viewer.replace("Upload Close","Close").replace("state Open {","state Open after 17ms => Begin {")
  .replace("on Upload","on Begin").replace("ignore Upload","");
const lookup=viewer.replace("external Shelf {",
  "external Shelf {\n  send readonly lookup(key: String, timeout: Duration) -> Info | TimedOut")
  .replace("Open Sending terminal","Open Sending Looking terminal")
  .replace('ignore Upload\n    on Close(c) => enter Closed("View closed")','ignore Upload\n    ignore Close')
  .replace("on Shelf.add::{Saved | TimedOut | UncertainCrash}",`on Shelf.add::TimedOut => {
      send Shelf.lookup(key, timeout: 1s)
      enter Looking
    }
    on Shelf.add::{Saved | UncertainCrash} => enter Closed("Done")
  }
  state Looking {
    ignore Upload
    on Close(c) => enter Closed("View closed")
    on Shelf.lookup::{Info | TimedOut}`)
  .replace('Sending => "Loading"','Sending => "Loading"\n  Looking => "Checking"');

async function sample(t,source) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-stop-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"sample.gamma");
  writeFileSync(file,source);
  const plan=inductionPlan(gamma,file), {digest}=plan;
  const actions=await callerActions(gamma,file,digest,plan);
  assert.equal(actions.status,"proved",actions.error);
  const run=()=>stopContrast(gamma,file,digest,{callerActions:actions});
  const report=JSON.parse(JSON.stringify(await run()??null));
  const rows=checkedStopContrasts(report,digest);
  const lines=stopContrastLines(report,digest);
  assert.equal(rows.length,lines.length);
  if (report) assert.ok(["sampled","open"].includes(report.status),report.error);
  return {actions,report,rows,lines,run,file,digest};
}

test("the same public answer can intentionally describe a local close",async t=>{
  const x=await sample(t,viewer);
  assert.equal(x.rows.length,1);
  const [r]=x.rows;
  assert.deepEqual(r.early.inputs,[...r.prefix,r.caller]);
  assert.equal(r.early.requests.length,0);
  assert.ok(r.caller.event.eventId && typeof r.caller.event.payload.note==="string");
  assert.deepEqual(r.recorded.inputs,[r.caller]);
  assert.deepEqual(r.empty.inputs,[r.caller]);
  assert.deepEqual(r.empty.records,[]);
  assert.deepEqual(r.recorded.records,[{method:"Shelf.add",payload:r.write.payload}]);
  assert.equal(r.recorded.writeStatus,"Cancelled");
  assert.match(x.lines[0],/0 ms.*Close in Open.*View closed.*before any write.*Shelf.add.*0 ms.*Close in Sending.*zero or one/);
  assert.doesNotMatch(x.lines[0],/bug|mistake|should|guarantee/i);
});

test("the three review views describe the same local answer",async t=>{
  const {file}=await sample(t,viewer), out=file+".audit";
  const full=execFileSync(gamma,["review",file,"--out",out],{timeout:180000,encoding:"utf8"});
  const report=JSON.parse(readFileSync(join(out,"report.json")));
  assert.equal(report.status,"analyzed");
  assert.match(full,/Close in Open returned "View closed" before any write was queued/);
  const summary=/Close in Open and Sending → same Closed answer.*Shelf.add.*test recipient had 0 or 1 record/;
  const detail=/Close in Sending gave that answer with zero or one record/;
  const table=()=>decisionLines(report).join(" ").replace(/\s+/g," ");
  assert.match(brief(report),summary);
  assert.match(table(),detail);
  report.evidence.stopContrast.rows[0].recorded.records=[];
  assert.doesNotMatch(brief(report),summary);
  assert.doesNotMatch(table(),detail);
});

test("an independent real runner sees a handoff only on the later branch",async t=>{
  const x=await sample(t,viewer);
  const {bindings}=await compile(gamma,x.file);
  const [r]=x.rows;
  for (const late of [false,true]) {
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>0});
    const calls=[], reply=Promise.withResolvers();
    const worker=createRunner(bindings.viewerMachine,db,{execSend(c){ calls.push(c);return reply.promise; }});
    let pump;
    try {
      worker.create("instance",r.prefix[0].init);
      if (late) {
        worker.dispatch("instance",r.trigger.event);
        pump=worker.pump("instance");
      }
      assert.equal(calls.length,Number(late));
      if (late) assert.deepEqual(calls[0].payload,r.write.payload);
      assert.equal(worker.dispatch("instance",r.caller.event).accepted,true);
      const rows=db.db.prepare("SELECT status FROM outbox").all();
      assert.deepEqual(rows.map(a=>a.status),late?["Cancelled"]:[]);
      reply.resolve({tag:"Saved"});
      await pump;
      const state=worker.getState("instance").state;
      assert.equal(bindings.viewerViews.v1(state),r.ending.views.v1);
    } finally {reply.resolve({tag:"Saved"});await pump;db.close();}
  }
});

test("different public views and a different raw terminal value suppress the comparison",async t=>{
  for (const source of [different,different.slice(0,different.indexOf("view v1"))]) {
    const x=await sample(t,source);
    assert.equal(x.report.status,"open");
    assert.deepEqual(x.lines,[]);
  }
});

test("an alarm actually hands off the write on the same pump",async t=>{
  const x=await sample(t,timed);
  assert.equal(x.rows[0].trigger.event.timerId,1);
  assert.equal(x.rows[0].caller.atMs,17);
  assert.match(x.lines[0],/17 ms.*Begin.*Shelf.add.*17 ms/);
});

test("after a timeout the stop retires a live read",async t=>{
  const x=await sample(t,lookup);
  const [row]=x.rows;
  assert.equal(row.recorded.read.kind,"Shelf.lookup");
  assert.equal(row.recorded.read.atMs,1000);
  assert.equal(row.recorded.readStatus,"Cancelled");
  assert.equal(row.recorded.writeStatus,"Settled");
  assert.equal(row.caller.atMs,1000);
  assert.deepEqual(row.caller,row.recorded.inputs.at(-1));
  assert.match(x.lines[0],/1000 ms.*Shelf.add.*0 ms.*Close in Looking.*timeout.*Shelf.lookup/);
});

test("missing early stop and ignored later inputs stay open",async t=>{
  for (const source of [viewer.replace('on Close(c) => enter Closed("View closed")',"ignore Close"),
      viewer.replace('ignore Upload\n    on Close(c) => enter Closed("View closed")','ignore Upload\n    ignore Close')]) {
    const x=await sample(t,source);
    assert.deepEqual(x.lines,[]);
  }
});

test("renaming calls and states does not change selection",async t=>{
  const renamed=viewer.replaceAll("Close","Foo").replaceAll("Upload","Bar").replaceAll("add","store")
    .replaceAll("Shelf","Box").replaceAll("View closed","Panel hidden");
  const x=await sample(t,renamed);
  assert.match(x.lines[0],/Foo.*Panel hidden.*Bar.*Box.store/);
});

test("stale evidence and an edited source cannot suggest a result",async t=>{
  const x=await sample(t,viewer);
  assert.deepEqual(stopContrastLines(x.report,"wrong"),[]);
  x.report.rows[0].write.atMs++;
  assert.deepEqual(stopContrastLines(x.report,x.digest),[]);
  x.actions.samples[0].inputs[0].atMs++;
  assert.equal(await x.run(),undefined);
  x.actions.samples[0].inputs[0].atMs--;
  writeFileSync(x.file,different);
  assert.equal((await x.run()).status,"unverified");
});

test("a changed stored payload fails the comparison",async t=>{
  const x=await sample(t,viewer);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const r=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET payload_json='{}' WHERE status='Pending'");
    return r;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement");
  assert.match(report.error,/queue/);
  assert.deepEqual(stopContrastLines(report,x.digest),[]);
});

test("a mismatched retirement after the handoff fails the comparison",async t=>{
  const x=await sample(t,viewer);
  const {dispatchEvent}=SqliteGammaStore.prototype;
  t.mock.method(SqliteGammaStore.prototype,"dispatchEvent",function(...args){
    const r=dispatchEvent.apply(this,args);
    this.db.exec("UPDATE outbox SET status='Settled' WHERE status='Cancelled' AND claim_gen=1");
    return r;
  });
  const report=await x.run();
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/retired/);
  assert.deepEqual(stopContrastLines(report,x.digest),[]);
});
