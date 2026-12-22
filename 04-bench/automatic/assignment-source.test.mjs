// An unchanged exit can carry the wrong values. Hold the actual program
// fixed and edit only one part of the solver projection in each test.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {checkSourceAssignments as compare} from "../../compiler/bin/model/assignment-source.mjs";
import {checkSourceGuards,watchingGuards} from "../../compiler/bin/model/guard-source.mjs";
import {checkDecisions,CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {gamma} from "./choice-cases.mjs";

const shop=resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma");
const raw=file=>JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8"}));

function temp(t) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-assignments-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

function sample(t,src) {
  const file=join(temp(t),"sample.gamma");
  writeFileSync(file,"module Desk\nversion 1\n"+src);
  return file;
}

// An actual desk receives two eligible quotes. Capture state on both
// sides of the deadline and the payload at the adapter boundary.
async function booking() {
  const {bindings}=await compile(gamma,shop);
  let now=0;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"first",nowMs:()=>now});
  const writes=[],order="print-42",due=60000;
  const Press={
    async quote({press,run}) {
      return {tag:"Offered",value:{press,run,ticket:press+"-7",cents:press==="Hill"?590:600,
        ready:press==="Hill"?50000:40000,expires:25000}};
    },
    async book(args,meta) {
      writes.push({args,timeout:meta.timeoutMs,cutoff:meta.safeUntilMs,state:db.getState("job").state});
      return {tag:"Gone"};
    }
  };
  const client=bindings.createDispatch({db,externals:{Press}});
  try {
    client.create("job",{order,due,run:{artwork:"festival.pdf",copies:80},budget:800});
    await client.runner.pump("job");
    const saved=db.getState("job").state;
    assert.equal(saved.tag,"Collecting");
    now=10000;
    await client.runner.pump("job");
    const winner=saved.value.hill.value;
    assert.equal(winner.cents,590);
    assert.equal(saved.value.pier.value.cents,600);
    assert.deepEqual(writes,[{args:{order,quote:winner},timeout:3000,cutoff:25000,
      state:{tag:"Booking",value:winner}}]);
    return {saved:saved.value,start:{order,due},now};
  } finally {await client.close();db.close();}
}

function price(plan,context) {
  const h=plan.handlers.find(h=>h.event==="Select");
  const route=h.routes.find(r=>r.to==="Booking");
  const atoms=[...plan.strings];
  const values=Object.entries(h.vars).map(([key,id])=>{
    const value=key.split(".").reduce((x,k)=>k==="#isSome"?x.tag==="Some":k==="#Some"?x.value:x[k],context);
    assert.notEqual(value,undefined,key);
    if (typeof value==="string" && !atoms.includes(value)) atoms.push(value);
    return "(assert (= "+id+" "+(typeof value==="string"?atoms.indexOf(value):value)+"))";
  });
  const keys=[route.updates["saved.cents"],route.sends[0].fields["sent.quote.cents"]];
  const input=[plan.smt,...values,"(assert "+route.when+")","(check-sat)",
    ...keys.map(k=>"(get-value ("+k+"))")].join("\n");
  const answer=execFileSync("z3",["-in"],{input,encoding:"utf8"});
  assert.match(answer,/^sat\n/);
  return [...answer.matchAll(/\(\(\w+ (\d+)\)\)/g)].map(m=>Number(m[1]));
}

test("choosing the dearer press changes both prices while preserving every exit",async t=>{
  const p=raw(shop),context=await booking(),dir=temp(t);
  const result=compare(p,dir);
  assert.deepEqual([result.fields,result.checked,result.inactive,result.open],[277,249,28,0]);
  const proof=join(dir,result.proof.file);
  assert.equal(hash(readFileSync(proof)),result.proof.digest);
  assert.deepEqual(execFileSync("z3",[proof],{encoding:"utf8"}).trim().split(/\s+/),result.proof.expected);
  const less=p.smt.match(/\(< t\d+ t\d+\)/)[0];
  const q={...p,smt:p.smt.replaceAll(less,less.replace("<",">"))};
  for (const candidate of [p,q]) {
    checkDecisions(structuredClone(candidate));
    const guards=checkSourceGuards(candidate);
    assert.equal(guards.checked,4);
  }
  assert.deepEqual(price(p,context),[590,590]);
  assert.deepEqual(price(q,context),[600,600]);
  assert.throws(()=>compare(q),/Select.*saved.cents.*Press.book.*sent.quote.cents/);
  await assert.rejects(watchingGuards(async()=>{
    try {compare(q);} catch {}
  }),CoverageError);
});

test("time, ordering and individual arguments are separate from the chosen exit",()=>{
  const p=raw(shop);
  for (const edit of [
    r=>r.updates["saved.cents"]="901",
    r=>r.sends[0].fields["sent.quote.ticket"]=r.sends[0].fields["sent.order"],
    r=>r.sends[0].timeout="3001",
    r=>r.sends[0].safeUntil="0",
    r=>r.sends[0].when="false",
    r=>r.sends[0].timeout="3000) (assert false",
  ]) {
    const q=structuredClone(p);
    edit(q.handlers.find(h=>h.event==="Select").routes[1]);
    assert.throws(()=>compare(q),CoverageError);
  }
  p.handlers[0].routes[0].sends.reverse();
  assert.throws(()=>compare(p),CoverageError);
});

test("a straight-line send sees its own scope even when a name changes before entry",t=>{
  const file=sample(t,`external Hoist {
  send carry(here: Int, there: Int, timeout: Duration) -> Ok | TimedOut | UncertainCrash
}
states v1 { Waiting(Int) terminal Done }
machine Parcel(n: Int) uses Hoist {
  init() => {
    let x = n + 1
    send Hoist.carry(there: 7, here: x, timeout: 2s)
    let x = n - 1
    enter Waiting(x)
  }
  state Waiting {
    on Hoist.carry::{Ok | TimedOut | UncertainCrash} => enter Done
  }
}
`);
  const p=raw(file);
  assert.equal(checkSourceGuards(p).branches,0);
  const result=compare(p);
  assert.deepEqual([result.fields,result.checked],[4,4]);
  const r=p.handlers[0].routes[0],send=r.sends[0];
  send.fields["sent.here"]=r.updates.saved;
  assert.throws(()=>compare(p),/sent.here/);
});

test("inactive option payloads and impossible paths cannot earn credit",t=>{
  const file=sample(t,`states v1 { terminal Done(Option<Int>) }
machine Parcel(n: Nat) {
  init() => if n < 0 { enter Done(Some(7)) } else { enter Done(None) }
}
`);
  const p=raw(file);
  assert.deepEqual(compare(p).checked,1);
  assert.equal(compare(p).inactive,3);
  const [unused,used]=p.handlers[0].routes;
  unused.updates["saved.#Some"]="14";
  used.updates["saved.#Some"]="99";
  assert.equal(compare(p).inactive,3);
  used.updates["saved.#isSome"]="true";
  assert.throws(()=>compare(p),/saved\.#isSome/);
});

test("a missing projected expression stays open and its premises cannot hide a wrong one",t=>{
  const file=sample(t,`states v1 { terminal Done(Int) }
machine Parcel(a: Int) {
  init() => enter Done(a / 3)
}
`);
  const p=raw(file);
  const h=p.handlers[0],r=h.routes[0];
  assert.equal(compare(p).checked,1);
  delete r.updates.saved;
  assert.equal(compare(p).open,1);
  h.valid=h.domain="false";
  r.updates.saved="0";
  assert.throws(()=>compare(p),/init.*saved/);
  assert.throws(()=>compare({...p,smt:p.smt+"(assert false)\n"}),CoverageError);
  assert.throws(()=>compare({...p,assignmentSource:undefined}),CoverageError);
});

test("a changed projection stops the CLI before it reports a proof",t=>{
  const dir=temp(t),bad=join(dir,"different.mjs");
  const file=sample(t,`states v1 { terminal Done(Int) }
machine Desk(n: Int) {
  init() => enter Done(n)
}
`);
  writeFileSync(bad,`#!/usr/bin/env node
import {spawnSync} from "node:child_process";
const args=process.argv.slice(2);
const r=spawnSync(${JSON.stringify(gamma)},args,{encoding:"utf8",maxBuffer:16<<20});
if(["__induction-plan","__core-plan"].includes(args[0])) {
  const whole=JSON.parse(r.stdout),p=whole.plan ?? whole;
  p.handlers[0].routes[0].updates.saved="17";
  r.stdout=JSON.stringify(whole);
}
process.stdout.write(r.stdout);
process.stderr.write(r.stderr);
process.exitCode=r.status;
`,{mode:0o755});
  assert.equal(inductionPlan(gamma,file).assignments.checked,1);
  assert.throws(()=>inductionPlan(bad,file),CoverageError);
  const cli=resolve(import.meta.dirname,"../../compiler/bin/review.mjs");
  const r=spawnSync(process.execPath,[cli,bad,file,"--json"],{encoding:"utf8",maxBuffer:16<<20});
  assert.equal(r.status,1,r.stderr);
  const report=JSON.parse(r.stdout);
  assert.equal(report.status,"failed",report.error);
  assert.match(report.error,/Solver values disagree.*saved/);
  assert.equal(report.evidence.core.completed,undefined);
  assert.ok(report.evidence.core.subjects.every(s=>s.questions.every(q=>q.status!=="proved")));
});
