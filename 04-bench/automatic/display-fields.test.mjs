// Check field equality separately from two concrete histories. No owner
// policy or previous implementation is supplied to the review.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { displayFields,displayLines,replayDisplay } from "../../compiler/bin/model/display-fields.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile,hash } from "../../compiler/bin/model/load.mjs";
import { RequestMismatch } from "../../compiler/bin/model/replay-commands.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source=readFileSync(resolve(import.meta.dirname,"../grain/main.gamma"),"utf8");
const wrong=source.replace("enter Ready(code)","enter Ready(lot)");

function example(t,text) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-receipt-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"main.gamma");
  writeFileSync(file,text);
  const plan=inductionPlan(gamma,file);
  const run=()=>displayFields(gamma,file,plan.digest,plan,dir);
  return {dir,file,plan,run};
}

function audit(dir,result,from) {
  const [r]=result.rows;
  assert.equal(r.status,"proved",JSON.stringify(result).slice(-550));
  assert.equal(r.source,from);
  const script=join(dir,r.proof.file);
  assert.equal(hash(readFileSync(script)),r.proof.digest);
  assert.equal(execFileSync("z3",[script],{encoding:"utf8"}).trim(),"sat\nunsat");
  const [a,b]=r.samples;
  assert.notEqual(a.changed,b.changed);
  assert.deepEqual(a.trace.slice(0,-1),b.trace.slice(0,-1));
  assert.equal(a.trace.at(-1).event.attemptId,b.trace.at(-1).event.attemptId);
  assert.equal(a.trace.at(-1).atMs,b.trace.at(-1).atMs);
  return r;
}

for (const [text,from] of [[source,"input"],[wrong,"start.lot"]])
  test("CLI reports the displayed ticket equal to "+from,async t=>{
    const {dir,file,plan}=example(t,text);
    const output=execFileSync(gamma,["review","main.gamma","--brief","--out","audit"],{
      cwd:dir,encoding:"utf8",timeout:95000
    });
    const {evidence}=JSON.parse(readFileSync(join(dir,"audit/report.json")));
    const result=evidence.displayFields;
    const row=audit(join(dir,"audit/current"),result,from);
    assert.equal(row.field,"v1.ticket");
    assert.equal(row.probe,"input");
    assert(output.includes("If Yard.reserve::Booked takes Reserving → Ready, a successful read gives v1.ticket = "+
      (from==="input" ? "reply" : from)+"."),output);
    assert.match(output,/If Lab.test::Measured commits/);
    assert.match(output,/Withdraw → Withdrawn/);
    assert.deepEqual(displayLines(result,"older"),[]);
    const details=displayLines(result,plan.digest);
    assert.equal(details.length,2);
    for (const s of row.samples) {
      assert.equal(s.shown,from==="input" ? s.changed : s.trace[0].init.lot);
      assert(details[1].includes(JSON.stringify(s.changed)+" → "+JSON.stringify(s.shown)));
    }

    // Hand-crafted requests and replies, without the search or its samples.
    const {bindings:{intakeMachine:m,intakeViews:views}}=await compile(gamma,file);
    const db=new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
    try {
      for (const [i,code] of ["A-12","B-34","lot-7",""].entries()) {
        const id=String(i),lot="lot-7";
        db.createInstance(m,id,{lot,bin:"west",kg:101,seed:true});
        for (const [kind,tag,payload] of [
          ["Lab.test","Measured",{lot,tenths:120}],["Yard.reserve","Booked",code],
        ]) {
          const [cmd,...rest]=db.claimPendingOutbox(id,0,m.protocol.command);
          assert.equal(rest.length,0);
          assert.equal(cmd.kind,kind);
          if (kind==="Yard.reserve") assert.deepEqual(cmd.payload,{lot,bin:"west",spaces:2});
          const {attemptId,claimGen}=cmd;
          assert(db.dispatchEvent(m,id,{kind:kind+"::"+tag,payload,attemptId,claimGen}).accepted);
        }
        assert.deepEqual(views.v1(db.getState(id).state),{status:"Ready",ticket:from==="input" ? code : lot});
      }
    } finally { db.close(); }
  });

const station=`module Station
version 1
type Reading { turn_id: String, count: Nat, wet: Bool }
type Board { current_id: String, arrivals: Nat, rain: Bool }
external Gauge {
  send readonly read(station: String, timeout: Duration) -> Sample(Reading) | TimedOut
}
states v1 { Waiting terminal Posted(Reading) terminal Stopped }
view v1 -> Board {
  Waiting | Stopped => Board { current_id: "", arrivals: 0, rain: false }
  Posted(x) => Board { current_id: x.turn_id, arrivals: x.count, rain: x.wet }
}
machine Station(station: String) uses Gauge {
  init() => { send Gauge.read(station, timeout: 1s) enter Waiting }
  state Waiting {
    on Gauge.read::Sample(r) => enter Posted(r)
    on Gauge.read::TimedOut => enter Stopped
  }
}`;

test("reply record fields round-trip across distinct wire names and primitive types",async t=>{
  const {dir,run}=example(t,station);
  const result=await run();
  assert.equal(result.rows.length,3);
  for (const [field,from,key] of [
    ["v1.current_id","input.turn_id","turnId"],["v1.arrivals","input.count","count"],["v1.rain","input.wet","wet"]
  ]) {
    const r=audit(dir,{rows:result.rows.filter(x=>x.field===field)},from);
    const [a,b]=r.samples.map(s=>s.trace.at(-1).event.payload);
    assert.notEqual(a[key],b[key]);
    assert.deepEqual({...a,[key]:b[key]},b);
    for (const sample of r.samples) assert.equal(sample.shown,sample.changed);
  }
});

test("two applications of the rule and a rare disagreeing branch share the same destination",async t=>{
  const edited=body=>source.replace("enter Ready(code)",body);
  const good=example(t,edited("if kg == 43127 { enter Ready(code) } else { let same = code enter Ready(same) }"));
  const r=audit(good.dir,await good.run(),"input");
  assert.equal(r.assignments.length,2);
  const bad=await example(t,edited("if kg == 43127 { enter Ready(lot) } else { enter Ready(code) }")).run();
  assert.equal(bad.rows[0].status,"open");
  assert.match(bad.rows[0].reason,/unique equality/);
  assert.deepEqual(displayLines(bad,bad.digest),[]);
});

test("a computed display and two necessarily equal identifiers do not establish a unique copy",async t=>{
  const computed=source.replace("ticket: code",'ticket: if code == "unused" { code } else { code }');
  const {plan,run}=example(t,computed);
  assert.equal(plan.viewCopies.length,0);
  assert.equal(await run(),undefined);
  const guarded=source.replace("enter Ready(code)","if code == lot { enter Ready(code) } else { enter Divert }");
  const r=await example(t,guarded).run();
  assert.equal(r.rows[0].status,"open");
  assert.match(r.rows[0].reason,/unique equality/);
});

test("one possible reading cannot establish two different replies for that field",async t=>{
  const text=station.replace("enter Posted(r)","if r.count == 16 { enter Posted(r) } else { enter Stopped }");
  const result=await example(t,text).run();
  assert.equal(result.rows.find(r=>r.field==="v1.arrivals").status,"open");
  assert.equal(result.rows.find(r=>r.field==="v1.rain").status,"proved");
});

test("wrong source digest and wrong view metadata cannot support a displayed equality",async t=>{
  const {file,plan}=example(t,source);
  const changed=structuredClone(plan);
  changed.viewCopies[0].to=["status"];
  const stale=await displayFields(gamma,file,plan.digest,changed);
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/View copies changed/);
  writeFileSync(file,wrong);
  const other=await displayFields(gamma,file,plan.digest,plan);
  assert.equal(other.status,"unverified");
  assert.match(other.error,/Program changed/);
});

test("a changed assignment in the certificate, generated view or adapter is detected independently",async t=>{
  const {dir,file,plan,run}=example(t,source);
  const result=await run();
  const row=audit(dir,result,"input");
  const script=readFileSync(join(dir,row.proof.file),"utf8");
  const {vars}=plan.handlers.find(h=>h.event===row.event);
  const altered=script.replace("(distinct "+vars.input+" "+vars.input+")","(distinct "+vars.input+" "+vars["start.lot"]+")");
  assert.equal(execFileSync("z3",["-in","-smt2"],{input:altered,encoding:"utf8"}).trim(),"sat\nsat");
  const p=await enforcedProgram(gamma,file),fresh=await program(gamma,file,p);
  const path=row.samples[0].trace;
  const read=fresh.views.v1;
  const wrongView={...fresh,views:{v1:s=>({...read(s),ticket:"constant"})}};
  await assert.rejects(replayDisplay(p,wrongView,row,row,path),/Generated view or saved value contradicts/);
  const m=fresh.machine;
  const other={...fresh,machine:{...m,step(...args) {
    const next=m.step(...args);
    for (const c of next.outboxCmds) if (c.kind==="Yard.reserve") c.payload.bin="different";
    return next;
  }}};
  await assert.rejects(replayDisplay(p,other,row,row,path),RequestMismatch);
});
