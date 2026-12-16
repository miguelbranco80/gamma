import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { guardEvidence } from "../../../compiler/bin/model/guard-evidence.mjs";
import { guardHistories } from "../../../compiler/bin/model/guard-history.mjs";
import { guardProvenance } from "../../../compiler/bin/model/guard-provenance.mjs";
import { compile, hash } from "../../../compiler/bin/model/load.mjs";
import { createRunner, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { invoke, stripped } from "../bare.mjs";
import { checkIssued } from "../../../compiler/bin/model/guard-review.mjs";

const gamma = resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const rooms = "04-bench/exp6-first-use/rooms/main.gamma";
const current = resolve(import.meta.dirname,"../../..",rooms);
function file(t,text) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-issued-"));
  t.after(()=>rmSync(dir,{ recursive:true,force:true }));
  const path = join(dir,"app.gamma");
  writeFileSync(path,text);
  return path;
}
async function compare(files,out) {
  const raw = await guardEvidence(gamma,files,{out});
  assert.equal(raw.status,"loss",JSON.stringify(raw));
  const original = structuredClone(raw);
  const report = guardProvenance(gamma,files,raw,out);
  assert.deepEqual(raw,original);
  assert.equal(report.status,"analyzed",report.error);
  return {raw,checks:report.checks,proof:report};
}

test("Reserve narrows the old protocol but must accept all three old requests, including retries",async t=>{
  const previous = file(t,stripped(rooms)), files = [previous,current];
  const out = resolve(previous,"..");
  const {raw,checks} = await compare(files,out);
  assert.deepEqual(checks.map(x=>x.operation),["Calendar.check","Calendar.claim","Calendar.lookup"]);
  for (const c of checks) {
    assert.equal(c.status,"preserved");
    assert.deepEqual(c.answers,{previous:"sat",lost:"unsat"});
    const script = readFileSync(join(out,"guard-provenance",c.file),"utf8");
    assert.equal(hash(script),c.digest);
    const p = spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
    assert.equal(p.status,0,p.stderr);
    assert.deepEqual(p.stdout.trim().split(/\s+/),["sat","unsat"]);
  }
  assert.deepEqual(checks[0].fields,[{field:"room",term:["arg","room"]}]);
  assert.notEqual(raw.checks[0].lost.context.room,raw.checks[0].lost.request.room);
  assert.deepEqual((await guardHistories(gamma,files,raw)).witnesses,[]);
  const stale = guardProvenance(gamma,[current,current],raw);
  assert.equal(stale.status,"unverified");
  assert.match(stale.error,/Build changed/);

  // Independent host oracle. Only the modified copy violates provenance.
  const [old,next] = await Promise.all(files.map(f=>compile(gamma,f)));
  const store = new SqliteGammaStore({dbPath:":memory:",bootId:"test",nowMs:()=>0});
  try {
    const runner = createRunner(old.bindings.reserveMachine,store,{});
    runner.create("r",{operation:"a",room:"cedar",slot:"sat",customer:"Ada"});
    const payload = ()=>JSON.parse(store.db.prepare("SELECT payload_json FROM outbox").get().payload_json);
    assert.deepEqual(payload(),{room:"cedar"});
    store.upgrade(next.bindings.reserveMachine);
    store.db.prepare("UPDATE outbox SET payload_json=?").run(JSON.stringify({room:"oak"}));
    assert.throws(()=>store.upgrade(next.bindings.reserveMachine),/same_room/);
  } finally { store.close(); }
});

const machine = (type,value,extra="",follow="enter Done")=>`module Read
version 1
external Desk { send readonly find(job_id: ${type}, timeout: Duration) -> Found(${type}) | TimedOut }
states v1 { Waiting terminal Done }
machine Read(work_id: ${type}, other: ${type}) uses Desk {
  init() => { send Desk.find(${value},timeout: 1s) ${extra} enter Waiting }
  state Waiting {
    on Desk.find::Found(n) => { ${follow} }
    on Desk.find::TimedOut => enter Done
  }
}
`;
const guard = pred=>"contract { enforce target on Desk.find(sent) => "+pred+" }";

test("a retry, second call, fresh answer or impossible old send cannot supply the missing equality",async t=>{
  const id = guard("sent == work_id");
  for (const source of [
    machine("String","work_id","send Desk.find(other,timeout:1s)"), // same line
    machine("String","work_id","","send Desk.find(other,timeout:1s) enter Waiting"),
    machine("String","work_id","","send Desk.find(n,timeout:1s) enter Waiting"),
    machine("String","fresh").replace("init()","init(fresh: String)"),
  ]) {
    const {checks:[c]} = await compare([file(t,source),file(t,source+id)]);
    assert.equal(c.status,"open");
    assert.deepEqual(c.fields,[]);
  }
  const app = machine("Int","work_id");
  const {checks:[empty]} = await compare([file(t,app+guard("sent != work_id")), file(t,app+id)]);
  assert.equal(empty.status,"open");
  assert.equal(empty.answers.previous,"unsat");
});

test("preserve literal identities, arithmetic and append order while leaving possible failures open", async t=>{
  for (const [type,value,predicate,status] of [
    ["Bool","true","sent","preserved"],
    ["String",'"a"','sent != "b"',"preserved"],
    ["String",'"a"','sent == "b"',"open"],
    ["Int","work_id / 3","sent == work_id / 3","preserved"],
    ["Int","work_id","sent == work_id && work_id + 1 != work_id","open"],
    ["String",'"x" + work_id','sent == "x" + work_id',"preserved"],
    ["String",'"x" + work_id','sent == work_id + "x"',"open"],
    ["String",'("x" + work_id) + "y"','sent == "x" + (work_id + "y")',"open"],
  ]) {
    const source = machine(type,value);
    const {checks:[c]} = await compare([file(t,source),file(t,source+guard(predicate))]);
    assert.equal(c.status,status,JSON.stringify(c));
  }
});

test("the old request can restrict a reply guard, the adapter's own answer stays free", async t=>{
  const source = machine("String","work_id");
  for (const [other,status] of [["work_id","preserved"],["answer","open"]]) {
    const rule = "contract { enforce match_job on Desk.find::Found(sent, answer) => sent == "+other+" }";
    const {checks:[c]} = await compare([file(t,source),file(t,source+rule)]);
    assert.equal(c.reply,"Found");
    assert.equal(c.status,status);
  }
});

test("the release review distinguishes the old program from the old protocol",t=>{
  const previous=file(t,stripped(rooms)),dir=resolve(previous,"..");
  const p=invoke(dir,gamma,["review",previous,current,"--out","proof"]);
  const {status,evidence:e}=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.equal(e.guardAdmission.status,"loss");
  assert.equal(e.guardProvenance.status,"analyzed");
  assert.deepEqual(e.guardProvenance.checks.map(c=>c.status),["preserved","preserved","preserved"]);
  assert.notEqual(status,"preserved");
  assert.match(p.stdout,/stricter for Calendar.*previous code issued/);
  const proof=e.guardProvenance, {operation,reply}=proof.checks[0];
  checkIssued(proof,{witnesses:[{operation,reply:"AnotherAnswer"}]});
  assert.equal(proof.status,"analyzed");
  checkIssued(proof,{witnesses:[{operation,reply}]});
  assert.equal(proof.status,"disagreement");
  assert.match(proof.error,/contradicts/);
});

test("a different rejected tuple can reproduce on both copies of a real old request", async t=>{
  for (const [type,value,predicate] of [
    ["String","work_id",'sent == work_id && sent != "rare"'],
    ["Int","work_id","sent == work_id && work_id + 1 != work_id"],
    ["String",'"A" + work_id','sent == "B" + work_id'],
  ]) {
    const source = machine(type,value);
    const files = [file(t,source),file(t,source+guard(predicate))];
    const {raw,proof} = structuredClone(await compare(files));
    assert.equal(proof.checks[0].status,"open");
    // Force one real protocol difference that the old machine never
    // generates, regardless of which satisfying tuple Z3 returned first.
    const lost = raw.checks[0].lost;
    lost.context.workId = type==="Int" ? 0 : "other";
    lost.request.jobId = type==="Int" ? 1 : "different";
    assert.equal((await guardHistories(gamma,files,raw)).status,"unverified");
    const report = await guardHistories(gamma,files,raw,proof);
    assert.equal(report.status,"changed",JSON.stringify(report));
    assert.deepEqual(report.witnesses.map(w=>w.command.status),["Pending","Dispatched"]);
    for (const w of report.witnesses) {
      assert(w.fromOldEquations && w.replayed && w.before.accepted && !w.after.accepted);
      const v = w.command.payload.jobId;
      if (type==="Int") { assert.equal(v,Number.MAX_SAFE_INTEGER); assert.equal(w.after.error,"ArithmeticError"); }
      else if (value==="work_id") assert.equal(v,"rare");
      else assert.equal(v,"A"+w.context.workId);
    }
    proof.digests[1]="stale";
    assert.equal((await guardHistories(gamma,files,raw,proof)).status,"unverified");
  }
});

test("a proposal for a possible reply still needs direct admission and actual delivery", async t=>{
  const source = machine("String","work_id");
  const rule = 'contract { enforce keep on Desk.find::Found(sent, answer) => sent == work_id && answer != "rare" }';
  const files = [file(t,source),file(t,source+rule)];
  const {raw,proof} = structuredClone(await compare(files));
  const target = raw.checks.find(c=>c.reply);
  target.lost.context.workId="other";
  target.lost.request.jobId="different";
  const report = await guardHistories(gamma,files,raw,proof);
  assert.equal(report.status,"changed",JSON.stringify(report));
  for (const w of report.witnesses) {
    assert(w.fromOldEquations && w.replayed);
    assert.equal(w.event.payload,"rare");
    assert.equal(w.event.attemptId,w.command.attemptId);
  }
  proof.checks[0].proposal["reply.value"]="accepted";
  assert.deepEqual((await guardHistories(gamma,files,raw,proof)).witnesses,[]);
});

test("the public review actually opens the one excluded request",t=>{
  const source=machine("String","work_id");
  const previous=file(t,source),dir=resolve(previous,"..");
  const next=file(t,source+guard('sent == work_id && sent != "rare"'));
  const p=invoke(dir,gamma,["review",previous,next,"--out","proof"]);
  const {status,evidence:e}=JSON.parse(readFileSync(join(dir,"proof/report.json")));
  assert.equal(status,"changed",p.stdout);
  assert.equal(e.guardProvenance.checks[0].status,"open");
  assert.deepEqual(e.guardHistories.witnesses.map(w=>w.command.status),["Pending","Dispatched"]);
  for (const w of e.guardHistories.witnesses) {
    assert.equal(w.command.payload.jobId,"rare");
    assert.equal(w.context.workId,"rare");
    assert.equal(w.before.accepted,true);
    assert.equal(w.after.accepted,false);
  }
});
