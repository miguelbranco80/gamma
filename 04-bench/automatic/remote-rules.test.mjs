// Standalone sources, no owner contract, no companion trace. Check the
// concrete store directly as well as the generated decision certificates.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {SqliteGammaStore} from "../../runtime/src/index.ts";
import {enforcedProgram} from "../../compiler/bin/model/compare-rules.mjs";
import {decideEarly} from "../../compiler/bin/model/early-input-run.mjs";
import {assignmentLines,testText} from "../../compiler/bin/model/event-rule-text.mjs";
import {proveCases} from "../../compiler/bin/model/event-rules.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {compile,hash} from "../../compiler/bin/model/load.mjs";
import {freshDomain} from "../../compiler/bin/model/remote-domain.mjs";
import {checkRemoteExample,replayRemote} from "../../compiler/bin/model/remote-replay.mjs";
import {checkedRemoteCoverage,checkedRemoteRules,remoteRules} from "../../compiler/bin/model/remote-rules.mjs";
import {RequestMismatch} from "../../compiler/bin/model/replay-commands.mjs";
import {stripped} from "./bare.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const read=name=>readFileSync(join(import.meta.dirname,"..",name+".gamma"),"utf8");
const archive=r=>JSON.parse(JSON.stringify(r));
const litter=read("litter/cleanup"), air=read("aircheck/desk");
const field=(cell,name)=>cell.values.find(v=>v.field===name)?.value;

const relay=`module Relay
version 1
type Ticket { code: String, count: Nat }
external Desk {
  send readonly lookup(site: String, timeout: Duration) -> Found(Ticket) | Missing | TimedOut
}
external Printer {
  send print(code: String, copies: Nat, timeout: Duration, safe_until: Instant)
    -> Printed | Expired | TimedOut | UncertainCrash
}
states v1 { Waiting Printing(Nat) terminal Done(Nat) terminal Gone }
machine Relay(site: String, alternate: String) uses Desk, Printer {
  init() => {
    send Desk.lookup(site, timeout: 2s)
    enter Waiting
  }
  state Waiting {
    on Desk.lookup::Found(reply) => {
      if reply.code == site {
        send Printer.print(alternate, reply.count, timeout: 2s, safe_until: now + 4s)
        enter Printing(reply.count)
      } else {
        send Printer.print(reply.code, reply.count + 1, timeout: 3s, safe_until: now + 5s)
        enter Printing(reply.count + 1)
      }
    }
    on Desk.lookup::{Missing | TimedOut} => enter Gone
  }
  state Printing(n) after 10s => Stop {
    on Stop => enter Gone
    on Printer.print::Printed => enter Done(n)
    on Printer.print::{Expired | TimedOut | UncertainCrash} => enter Gone
  }
}`;

async function inspect(t,text,imports={}) {
  const {file,dir}=fixture(t,text);
  for (const [name,source] of Object.entries(imports)) writeFileSync(join(dir,name),source);
  const plan=inductionPlan(gamma,file), {digest}=plan;
  const report=archive(await remoteRules(gamma,file,digest,dir));
  assert.equal(report.status,"analyzed",report.error);
  assert.ok(checkedRemoteCoverage(report,digest));
  const rows=checkedRemoteRules(report,digest);
  assert.equal(report.totals.complete,rows.length);
  assert.equal(report.totals.examples,rows.reduce((n,r)=>n+r.examples.length,0));
  const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{maxBuffer:16<<20}));
  const inputs=raw.coverage.filter(([,event])=>event?.includes("::"));
  assert.deepEqual(report.rows.map(r=>[r.state,r.event,r.line,r.exits]),inputs.map(x=>[...x.slice(0,3),x[5].length]));
  for (const r of rows) {
    const exits=inputs.find(([s,e])=>s===r.state && e===r.event)[5];
    const script=join(dir,r.proof.file);
    assert.equal(hash(readFileSync(script)),r.proof.digest);
    const answers=execFileSync("z3",[script],{encoding:"utf8"}).trim().split(/\s+/);
    assert.deepEqual(answers,r.proof.expected);
    assert.deepEqual(answers,[...r.claim.fresh?.liveFlag?["sat","unsat"]:[],
      ...(r.claim.fresh?.absent??[]).flatMap(()=>["sat","unsat"]),
      ...r.claim.cells.flatMap(c=>c.calculation?.cases.map(()=>"sat")??["sat"]),
      ...(r.claim.excluded??[]).map(()=>"unsat"),"unsat"]);
    for (const [i,c] of r.claim.cells.entries()) {
      const sites=c.requests??(c.queue?[c.queue]:[]), [to,entered,line,sends,local,arm]=exits[c.index];
      const active=c.sites?c.sites.map(j=>sends[j]):sends;
      assert.deepEqual([c.to,c.entered,c.line,sites.map(q=>[q.operation,q.kind,q.line]),
        [],c.arm?[c.arm.event,c.arm.delayMs]:null],[to,entered,line,active.map(s=>s.slice(0,3)),local,arm]);
      if (c.sites) assert.deepEqual(r.claim.requestSites,sends.map(([operation,kind,line])=>({operation,kind,line})));
      else assert.ok(sends.every(q=>!q[3]));
      assert.deepEqual(c.unknown,[]);
      assert.ok(r.examples.some(e=>e.target.i===i && e.index===c.index && e.state.tag===c.to));
    }
  }
  return {file,plan,digest,report,rows};
}

test("the signup count survives a literal board and a source edit changes only the private value",async t=>{
  const a=await inspect(t,litter),b=await inspect(t,litter.replace("Choosing(people) }","Choosing(7) }"));
  for (const {rows} of [a,b]) {
    assert.equal(rows.length,7);
    assert.deepEqual(rows[0].claim.cells.map(c=>c.to),["Empty","Choosing"]);
    assert.equal(rows[0].examples[0].inputs.at(-1).event.payload,0);
    assert.deepEqual(rows[0].examples[1].views.v1,{message:"Choose route",teams:0});
  }
  const [good]=a.rows,[edited]=b.rows;
  assert.equal(good.event,"Desk.count::SignedUp");
  assert.deepEqual(field(good.claim.cells[1],"saved"),{key:"input"});
  assert.deepEqual(field(edited.claim.cells[1],"saved"),{literal:7});
  assert.equal(good.examples[1].state.value,good.examples[1].inputs.at(-1).event.payload);
  assert.equal(edited.examples[1].state.value,7);
  assert.deepEqual(checkedRemoteRules(a.report,b.digest),[]);
});

test("a late add queues a read, a missing read queues a write, and crash recovery uses a new boot",async t=>{
  const {rows}=await inspect(t,air);
  assert.equal(rows.length,7);
  const event=k=>rows.find(r=>r.event===k).examples[0];
  for (const tag of ["TimedOut","UncertainCrash"]) {
    const e=event("Playout.add::"+tag);
    assert.equal(e.state.tag,"Checking");
    assert.equal(e.request.kind,"Playout.find");
    assert.deepEqual(e.request.payload,{cue:e.prior.value.cue});
    assert.equal(e.request.readonly,true);
    assert.equal(e.request.timeoutMs,3000);
    assert.equal(e.reboots.length,Number(tag==="UncertainCrash"));
    if (tag==="TimedOut") assert.equal(e.inputs.at(-1).atMs,e.schedule.handoffAtMs+e.source.timeoutMs);
  }
  const {request,prior,state}=event("Playout.find::Missing");
  assert.equal(request.readonly,false);
  assert.equal(request.kind,"Playout.add");
  assert.deepEqual(request.payload,{cut:prior.value});
  assert.deepEqual(state,{tag:"Sending",value:prior.value});
  const found=rows.find(r=>r.event==="Playout.find::Found");
  assert.equal(found.examples.length,2);
  for (const e of found.examples) {
    const saved=e.inputs.at(-1).event.payload,cut=e.prior.value;
    assert.equal(e.state.tag,["cue","reel","start","length"].every(k=>cut[k]===saved[k])?"Queued":"Taken");
  }
});

test("the literal misses, retries and crashes in Depot and Sprint all have real examples",async t=>{
  for (const name of ["depot","sprint"]) {
    const {rows}=await inspect(t,read(name+"/packet/baseline"));
    assert.equal(rows.length,4);
    assert.equal(rows.find(r=>r.event.endsWith("::UncertainCrash")).examples[0].reboots.length,1);
    if (name==="depot") assert.deepEqual(field(rows[0].claim.cells[0],"saved"),{key:"input"});
    else {
      const saved=rows.find(r=>r.event.endsWith("::Saved"));
      assert.deepEqual(new Set(saved.examples.map(e=>e.state.tag)),new Set(["Posted","CheckDesk"]));
    }
  }
});

// This oracle uses no model or generated sample to calculate expectations.
async function print(t,file,code) {
  const {bindings:{relayMachine:m}}=await compile(gamma,file);
  let now=100;
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>now});
  t.after(()=>db.close());
  db.createInstance(m,"order",{site:"main",alternate:"backup"});
  const [{attemptId,claimGen}]=db.claimPendingOutbox("order",now,m.protocol.command);
  now=417;
  const reply={kind:"Desk.lookup::Found",payload:{code,count:13},attemptId,claimGen};
  assert.ok(db.dispatchEvent(m,"order",reply).accepted);
  const [q]=db.claimPendingOutbox("order",now,m.protocol.command);
  const [alarm]=db.findDueTimers("order",now+10000);
  return [db.getState("order").state,q.kind,q.payload,q.timeoutMs,q.safeUntilMs,alarm.name,alarm.dueAtMs];
}

test("same destination, two requests, two cutoffs and a new alarm with no view at all",async t=>{
  const {file,rows,plan}=await inspect(t,relay);
  assert.equal(rows.length,7);
  const [r]=rows;
  assert.deepEqual(r.claim.cells.map(c=>[c.index,c.to,c.queue.kind]),[[0,"Printing","write"],[1,"Printing","write"]]);
  assert.deepEqual(r.examples.map(e=>e.timers),[[{name:"Stop",due:10000}],[{name:"Stop",due:10000}]]);
  for (const e of r.examples) {
    const {code,count}=e.inputs.at(-1).event.payload,incoming=code===e.context.site;
    const n=incoming?count:count+1;
    assert.equal(e.index,incoming?0:1);
    assert.equal(e.state.value,n);
    assert.deepEqual(e.request.payload,{copies:n,code:incoming?e.context.alternate:code});
    assert.equal(e.request.timeoutMs,incoming?2000:3000);
    assert.equal(e.request.safeUntilMs,e.inputs.at(-1).atMs+(incoming?4000:5000));
  }
  assert.deepEqual(await print(t,file,"main"),[{tag:"Printing",value:13},"Printer.print",
    {code:"backup",copies:13},2000,4417,"Stop",10417]);
  assert.deepEqual(await print(t,file,"remote"),[{tag:"Printing",value:14},"Printer.print",
    {code:"remote",copies:14},3000,5417,"Stop",10417]);
  const changed=await inspect(t,relay.replace("print(alternate,","print(site,"));
  assert.deepEqual(field(changed.rows[0].claim.cells[0],"sent.code"),{key:"start.site"});
  assert.equal((await print(t,changed.file,"main"))[2].code,"main");
  const h=plan.handlers.find(h=>h.event===r.event);
  for (const edit of [c=>c.pop(),c=>c[0].values.pop(),c=>c[0].arm.delayMs++,
    c=>field(c[0],"sent.code").key="start.site",c=>field(c[0],"timeout").literal++,
    c=>field(c[0],"safeUntil").delta++,c=>c[1].index=0]) {
    const cells=archive(r.claim.cells);
    edit(cells);
    assert.throws(()=>proveCases(plan,h,cells),/assignment|Incomplete|Changed/);
  }
});

test("a proven exclusion has its own source query, a missing witness stays open",async t=>{
  const infeasible=await inspect(t,relay.replace("reply.code == site","reply.count / 2 * 2 == 1"));
  const [r]=infeasible.rows;
  assert.deepEqual(r.claim.excluded.map(x=>x.index),[0]);
  assert.deepEqual(r.proof.expected,["sat","unsat","unsat"]);
  assert.deepEqual(r.examples.map(e=>e.index),[1]);
  const missing=await inspect(t,relay.replace("reply.code == site","alternate == site")
    .replace("send Desk.lookup(site, timeout: 2s)\n    enter Waiting",
      "if alternate == site { send Desk.lookup(site, timeout: 2s) enter Waiting } else { enter Gone }"));
  const [row]=missing.report.rows;
  assert.equal(row.status,"open");
  assert.match(row.reason,/1 of 2/);
  assert.ok(!missing.rows.some(r=>r.event===row.event));
  const fifo=await inspect(t,relay.replace("states v1","event { Cancel }\nstates v1")
    .replace("state Waiting {","state Waiting { defer Cancel")
    .replace("on Stop =>","on Cancel => enter Gone\n    on Stop =>"));
  assert.match(fifo.report.rows[0].reason,/deferred Cancel/);
});

test("altered archived evidence withdraws the account, including counts and source keys",async t=>{
  const {digest,report}=await inspect(t,relay);
  for (const edit of [
    r=>r.rows.pop(),r=>r.rows.push(r.rows[0]),r=>r.totals.examples++,r=>r.rows[0].event="Other",
    r=>r.rows[0].claim.cells[0].arm.delayMs++,r=>r.rows[0].claim.cells[1].values.pop(),
    r=>r.rows[0].examples[0].index++,r=>r.rows[0].examples[0].inputs.at(-1).event.payload.code+="X",
    r=>r.rows[0].examples[0].state.value++,r=>r.rows[0].examples[0].request.safeUntilMs++,
    r=>r.rows[0].examples[0].source.claimGen++,r=>r.rows[0].proof.expected.pop(),
    r=>r.rows[0].proof.file+="x",r=>r.rows[0].proof.digest+="x"
  ]) {
    const stale=archive(report);
    edit(stale);
    assert.equal(checkedRemoteCoverage(stale,digest),undefined);
    assert.deepEqual(checkedRemoteRules(stale,digest),[]);
  }
});

test("a different deciding argument or the wrong proved branch cannot pass a fresh replay",async t=>{
  const {file,rows:[r]}=await inspect(t,relay), p=await enforcedProgram(gamma,file);
  let frame;
  const path=r.examples[0].inputs.map(input=>{
    const s=decideEarly(p,frame,input);
    frame=s.frame;
    return s;
  });
  await assert.rejects(replayRemote(p,path,r.claim,{i:1}),RequestMismatch);
  const fresh=await enforcedProgram(gamma,file,p), step=fresh.machine.step;
  fresh.machine.step=(state,event,...rest)=>step(state,
    {...event,payload:{...event.payload,count:event.payload.count===0?1:0}},...rest);
  await assert.rejects(replayRemote(fresh,path,r.claim,{i:0}),RequestMismatch);
});

for (const [where,sql] of [
  ["invalid state","UPDATE envelopes SET state_json=json_set(state_json,'$.value',-1) WHERE json_extract(state_json,'$.tag')='Printing'"],
  ["state","UPDATE envelopes SET state_json=json_set(state_json,'$.value',json_extract(state_json,'$.value')+1) "+
    "WHERE json_extract(state_json,'$.tag')='Printing'"],
  ["alarm","UPDATE timers SET due_at_ms=due_at_ms+1 WHERE name='Stop'"],
  ["request body","UPDATE outbox SET payload_json=json_set(payload_json,'$.code','host') WHERE kind='Printer.print'"],
  ["cutoff","UPDATE outbox SET safe_until_ms=safe_until_ms+1 WHERE kind='Printer.print'"],
]) test("a changed SQLite "+where+" cancels all remote credit",async t=>{
  const {file}=fixture(t,relay), {digest}=inductionPlan(gamma,file);
  const proto=SqliteGammaStore.prototype,persist=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result=persist.apply(this,args);
    changed+=this.db.prepare(sql).run().changes;
    return result;
  });
  const report=await remoteRules(gamma,file,digest);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.deepEqual(checkedRemoteRules(report,digest),[]);
});

test("the adapter must receive the payload SQLite actually issued",async t=>{
  const {file}=fixture(t,relay), proto=SqliteGammaStore.prototype,claim=proto.claimPendingOutbox;
  let changed=0;
  t.mock.method(proto,"claimPendingOutbox",function(...args) {
    const rows=claim.apply(this,args);
    for (const row of rows) if (row.kind==="Desk.lookup") { row.payload.site="changed"; changed++; }
    return rows;
  });
  const report=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(report.status,"disagreement",report.error);
  assert.match(report.error,/Claim differs/);
});

test("a timer can issue and expire a booking in one pump without a host call",async t=>{
  const {rows}=await inspect(t,read("auto-holdout/dispatch/dispatch"));
  assert.equal(rows.length,11);
  const [e]=rows.find(r=>r.event==="Press.book::Expired").examples;
  assert.equal(e.inputs.at(-2).event.kind,"Select");
  assert.equal(e.schedule.handoffAtMs,undefined);
  assert.equal(e.pause.claimedAtMs,e.inputs.at(-2).atMs);
  assert.equal(e.pause.untilMs,e.source.safeUntilMs);
  assert.equal(e.inputs.at(-1).event.payload.at,e.pause.untilMs);
  assert.equal(e.state.tag,"NoOffer");
});

test("the saved enum controls whether a timed-out read queues a retry",async t=>{
  const {rows}=await inspect(t,read("grain/main"));
  const row=rows.find(r=>r.event==="Lab.test::TimedOut");
  assert.equal(row.examples.length,2);
  assert.match(testText(row.claim.cells[0].condition.all[0]),/^saved is (First|Last)$/);
  assert.deepEqual(row.examples.map(e=>[e.prior.value.tag,e.request?.kind,e.state.tag]).sort(),
    [["First","Lab.test","Sampling"],["Last",undefined,"Hold"]]);
});

test("a computed divisor and an assembled variant keep every saved and sent leaf",async t=>{
  const {rows,plan}=await inspect(t,read("auto-holdout/pocket/pocket-copy"));
  assert.equal(rows.length,11);
  const image=rows.find(r=>r.event==="Album.inspect::Image");
  assert.deepEqual(image.examples.filter(e=>e.target.flag==="input.transparent")
    .map(e=>e.request.payload.recipe.format),["png","jpeg"]);
  const cases=new Set();
  for (const e of image.examples) {
    const v=e.inputs.at(-1).event.payload;
    const w=v.sideways?v.height:v.width, h=v.sideways?v.width:v.height;
    const longest=Math.max(w,h),limit=e.context.compact?640:1600;
    cases.add(Math.sign(longest-limit));
    const fit=x=>longest<=limit?x:Math.max(1,Math.trunc(x*limit/longest));
    assert.deepEqual(e.request.payload.recipe,{width:fit(w),height:fit(h),source:e.context.photo,format:v.transparent?"png":"jpeg"});
    assert.deepEqual(e.state.value,e.request.payload.recipe);
  }
  assert.deepEqual(cases,new Set([-1,0,1]));
  const saved=rows.find(r=>r.event==="Album.save::Saved");
  const [e]=saved.examples;
  assert.deepEqual(e.state.value,{tag:"Ready",value:{file:e.inputs.at(-1).event.payload,recipe:e.prior.value}});
  assert.match(assignmentLines(saved.claim.cells[0]).join("\n"),/Ready.*file = input/);
  const bad=archive(saved.claim.cells);
  bad[0].tags[0].values.pop();
  assert.throws(()=>proveCases(plan,plan.handlers.find(h=>h.event===saved.event),bad),/Changed enum/);
});

test("two sends on the same line keep both positions, types, arguments and windows",async t=>{
  const group=relay.replace("4s)","4s) send Printer.print(site, reply.count, timeout: 4s, safe_until: now + 8s)");
  const {file,rows:[r],plan}=await inspect(t,group), [first,other]=r.claim.cells;
  assert.equal(first.requests[0].line,first.requests[1].line);
  assert.equal(other.queue.operation,"Printer.print");
  assert.deepEqual(first.requests.map(q=>field(q,"sent.code").key),["start.alternate","start.site"]);
  assert.deepEqual(r.examples[0].requests.map(q=>[q.attemptId,q.timeoutMs,q.safeUntilMs]),
    [[2,2000,4000],[3,4000,8000]]);
  const h=plan.handlers.find(h=>h.event===r.event);
  for (const edit of [q=>q.reverse(),q=>q.pop(),q=>q[1]=q[0],q=>q[1].values.pop(),
    q=>q[1].values[1].type="Int",q=>field(q[1],"safeUntil").delta++,q=>field(q[1],"timeout").literal++]) {
    const bad=archive(r.claim.cells);
    edit(bad[0].requests);
    assert.throws(()=>proveCases(plan,h,bad),/Changed|Incomplete/);
  }
  // Detect a host/store error specific to the second position. The
  // first command and the saved value both remain correct.
  const proto=SqliteGammaStore.prototype, persist=proto.persistTransitionInTx;
  let changed=0;
  t.mock.method(proto,"persistTransitionInTx",function(...args) {
    const result=persist.apply(this,args);
    changed+=this.db.prepare("UPDATE outbox SET timeout_ms=timeout_ms+1 WHERE attempt_id=3").run().changes;
    return result;
  });
  const stale=await remoteRules(gamma,file);
  assert.ok(changed);
  assert.equal(stale.status,"disagreement",stale.error);
  assert.deepEqual(checkedRemoteRules(stale,stale.digest),[]);
});

test("one abandoned write recovers on a live worker, and two siblings keep their reservations",async t=>{
  const {rows}=await inspect(t,read("automatic/crates"));
  assert.equal(rows.length,9);
  const sample=(state,tag)=>rows.find(r=>r.state===state && r.event==="Dock.load::"+tag).examples[0];
  assert.deepEqual(sample("Three","Loaded").requests.map(q=>[q.attemptId,q.payload.stamp,q.timeoutMs]),
    [[4,"amber",1000],[5,"blue",2000]]);
  const {abandoned:a,reboots,source,request,state,prior}=sample("Three","UncertainCrash");
  assert.deepEqual(reboots,[]);
  assert.deepEqual(a.siblings,[2,3]);
  assert.equal(a.atMs,a.sentAtMs+a.leaseMs);
  assert.equal(a.attemptId,source.attemptId);
  assert.equal(a.claimGen,source.claimGen);
  assert.deepEqual(prior,state);
  assert.deepEqual([request.attemptId,request.payload.stamp,request.timeoutMs],[4,"coral",3000]);
  assert.deepEqual(sample("Two","UncertainCrash").abandoned.siblings,[5]);
  assert.equal(sample("One","UncertainCrash").reboots.length,1);
  const row=rows.find(r=>r.event==="Dock.load::UncertainCrash" && r.state==="Three");
  for (const edit of [e=>e.request.attemptId++,e=>e.schedule.handoffAtMs++,e=>e.schedule.beforeTimers.push({name:"X",due:10}),
    e=>e.abandoned.leaseMs++,e=>e.abandoned.siblings=[]]) {
    const e=archive(row.examples[0]);
    edit(e);
    assert.throws(()=>checkRemoteExample(row.claim,e),RequestMismatch);
  }
});

test("one return can queue zero, one or two writes, including the second write alone",async t=>{
  const source=`module OptionalPrint
version 1
external Desk {
  send readonly check(code: String, timeout: Duration) -> Found | TimedOut
}
external Printer {
  send print(code: String, timeout: Duration) -> Printed | TimedOut | UncertainCrash
}
states v1 { Waiting { left: Option<String>, right: Option<String> } Printing terminal Gone }
machine OptionalPrint(code: String, left: Bool, right: Bool) uses Desk, Printer {
  init() => {
    send Desk.check(code, timeout: 2s)
    enter Waiting { left: if left { Some("amber") } else { None }, right: if right { Some("blue") } else { None } }
  }
  state Waiting(s) {
    on Desk.check::Found => {
      if let Some(a) = s.left { send Printer.print(a, timeout: 1s) }
      if let Some(b) = s.right { send Printer.print(b, timeout: 2s) }
      enter Printing
    }
    on Desk.check::TimedOut => enter Gone
  }
  state Printing {
    on Printer.print::{Printed | TimedOut | UncertainCrash} => enter Gone
  }
}`;
  const {plan,rows:[r]}=await inspect(t,source);
  assert.equal(r.claim.fresh,undefined);
  assert.equal(r.exits,1);
  assert.deepEqual(r.claim.cells.map(c=>c.sites),[[],[0],[1],[0,1]]);
  assert.deepEqual(r.proof.expected,["sat","sat","sat","sat","unsat"]);
  for (const e of r.examples) {
    const {left,right}=e.context;
    const commands=e.requests??(e.request?[e.request]:[]);
    assert.deepEqual(commands.map(q=>[q.payload.code,q.timeoutMs]),[
      ...left?[["amber",1000]]:[],...right?[["blue",2000]]:[]]);
  }
  // Replacing the absent branch with a different mask still uses a
  // real route and valid arguments. Its activation must fail the proof.
  const h=plan.handlers.find(h=>h.event===r.event);
  const cells=archive(r.claim.cells);
  cells[0]={...cells[1],condition:cells[0].condition};
  assert.throws(()=>proveCases(plan,h,cells),/Incomplete or conflicting/);
});

test("a fresh attempt proves exactly which cancellation requests can run after a payout reply",async t=>{
  const {plan,rows}=await inspect(t,stripped("04-bench/exp2-payout/payout.gamma"),
    {"approval.gamma":stripped("04-bench/exp2-payout/approval.gamma")});
  const names=["budget","compliance"];
  for (const [i,name] of names.entries()) for (const tag of ["TimedOut","UncertainCrash"]) {
    const event="Checks.run_"+name+"::"+tag;
    const h=plan.handlers.find(h=>h.event===event),r=rows.find(r=>r.event===event);
    const {claim,examples}=r;
    assert.equal(claim.fresh.liveFlag,"saved."+name+".#isSome");
    assert.deepEqual(claim.requestSites.map(s=>s.operation),names.map(k=>"Checks.cancel_"+k));
    assert.deepEqual(claim.cells.map(c=>c.sites),[[i],[0,1]]);
    assert.deepEqual(r.proof.expected,["sat","unsat","sat","sat","unsat"]);
    for (const [j,e] of examples.entries()) {
      const active=j?names:[name],q=e.requests??[e.request];
      assert.deepEqual(q.map(x=>x.kind),active.map(k=>"Checks.cancel_"+k));
      assert.deepEqual(q.map(x=>x.payload.checkId),active.map(k=>e.prior.value[k].value.checkId));
      assert.ok(q.every(x=>x.timeoutMs===5000 && !x.readonly && x.payload.req===e.context.req));
      assert.deepEqual(e.state.value,{...e.prior.value,target:{tag:"ToRejected",value:"checks_timed_out"}});
      if (tag==="UncertainCrash") {
        assert.equal(e.reboots.length,j?0:1);
        if (j) assert.deepEqual(e.abandoned.siblings,[2-i]);
      }
    }
    assert.throws(()=>proveCases(plan,h,claim.cells),/Incomplete or conflicting/);
    const domain=freshDomain(plan,h,{bytes:2<<20});
    assert.deepEqual(domain.fresh,claim.fresh);
    for (const edit of [c=>c[1].sites.reverse(),c=>c[1].sites.pop(),
      c=>c[0].sites=[1-i],c=>c[1].options.pop(),c=>c[1].tags[0].values[0].value.literal+="x"]) {
      const cells=archive(claim.cells);
      edit(cells);
      assert.throws(()=>proveCases(plan,domain.handler,cells),/Changed|Missing|reordered/);
    }
  }
  // Injecting a second attempt after coverage must fail at the
  // decision inventory, before the uniqueness proof gets a vote.
  const worse=structuredClone(plan);
  const init=worse.handlers.find(h=>h.from===null).routes[0];
  init.sends.push(init.sends.find(s=>s.operation==="Checks.run_budget"));
  const h=worse.handlers.find(h=>h.event==="Checks.run_budget::TimedOut");
  assert.throws(()=>freshDomain(worse,h,{bytes:2<<20}),/changed effects or terms/);
});

test("changing one incoming assignment swaps the fresh variant exclusion and the terminal reply",async t=>{
  const text=stripped("04-bench/exp2-payout/tests/fixtures/drain.gamma");
  for (const changed of [false,true]) {
    const {plan,rows}=await inspect(t,changed?text.replace("ToRejected(why)","ToCancelled"):text);
    const r=rows.find(r=>r.event==="Compliance.cancel::Drained"),{claim}=r;
    const [e]=r.examples, absent=changed?"ToRejected":"ToCancelled";
    assert.deepEqual(claim.fresh.absent,["saved.target.#is_"+absent]);
    assert.deepEqual(claim.excluded.map(x=>x.index),[changed?0:1]);
    assert.deepEqual(e.state,changed?{tag:"Cancelled"}:{tag:"Rejected",value:e.inputs[1].event.payload});
    assert.equal(e.terminal,true);
    assert.deepEqual(r.proof.expected,["sat","unsat","sat","unsat","unsat"]);
    assert.throws(()=>proveCases(plan,plan.handlers.find(h=>h.event===r.event),claim.cells),/Incomplete/);
  }
});

test("division on a remote result uses signed truncation, with active nonzero and safe-integer obligations",async t=>{
  const source=`module Ratio
version 1
type Fraction { numerator: Int, denominator: Int }
external Desk {
  send readonly measure(site: String, timeout: Duration) -> Count(Fraction) | TimedOut
}
states v1 { Waiting terminal Scaled(Int) terminal Invalid }
machine Ratio(site: String) uses Desk {
  init() => {
    send Desk.measure(site, timeout: 2s)
    enter Waiting
  }
  state Waiting {
    on Desk.measure::Count(reply) => {
      if reply.denominator == 0 { enter Invalid }
      else { enter Scaled(reply.numerator / reply.denominator) }
    }
    on Desk.measure::TimedOut => enter Invalid
  }
}`;
  const {plan,file,rows:[r]}=await inspect(t,source);
  const c=r.claim.cells.find(c=>c.to==="Scaled");
  const [op,num,den]=field(c,"saved").formula;
  assert.deepEqual([op,num[1],den[1]],["/","input.numerator","input.denominator"]);
  const {machine:m}=await enforcedProgram(gamma,file);
  const db=new SqliteGammaStore({dbPath:":memory:",bootId:"oracle",nowMs:()=>10});
  t.after(()=>db.close());
  const max=Number.MAX_SAFE_INTEGER;
  for (const numerator of [-max,-7,0,7,max]) for (const denominator of [-3,-1,0,1,3]) {
    const id=numerator+"/"+denominator;
    db.createInstance(m,id,{site:"test"});
    const [{attemptId,claimGen}]=db.claimPendingOutbox(id,10,m.protocol.command);
    assert.ok(db.dispatchEvent(m,id,{kind:r.event,attemptId,claimGen,payload:{numerator,denominator}}).accepted);
    assert.deepEqual(db.getState(id).state,denominator?
      {tag:"Scaled",value:Number(BigInt(numerator)/BigInt(denominator))}:{tag:"Invalid"});
  }
  for (const expr of [["/",den,num],["/",num,["-",den,den]],["/",["-",["+",num,1],1],den]]) {
    const cells=archive(r.claim.cells);
    field(cells.find(c=>c.to==="Scaled"),"saved").formula=expr;
    assert.throws(()=>proveCases(plan,plan.handlers.find(h=>h.event===r.event),cells),/Incomplete/);
  }
});
