import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFileSync,writeFileSync } from "node:fs";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { checkpoints,recordedActions } from "../../compiler/bin/core/checkpoints.mjs";
import { response } from "../../compiler/bin/core/fair.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { replayScope,separateGuide,separate,refinement,checkCuts } from "../../compiler/bin/core/separate.mjs";
import { checkModel,temporal } from "../../compiler/bin/core/temporal.mjs";
import { properties,render } from "../../compiler/bin/core/tla.mjs";
import { groups,reference,transactions,visibility } from "../../compiler/bin/core/groups.mjs";
import { deliverEarly } from "../../compiler/bin/core/group-run.mjs";
import { matchHistory } from "../../compiler/bin/core/history.mjs";
import { correspondenceFailures } from "../../compiler/bin/core/review.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name+".gamma");
const editing = path("exp10-cue-meter/original"), payout = path("exp2-payout/payout");
const options = {ordered:true,fifo:2};

async function load(file,settings) {
  const u = structural(gamma,file,settings);
  prepare(u);
  certify(u);
  await bind(gamma,u);
  const {table} = await finite(u);
  return {u,g:schedule(table,options),table};
}

function take(g,from,action,event) {
  const row = g.edges[from].find(e=>e.action === action && (!event ||
    g.table.moves[g.states[e.to].last[0]-1]?.event === event));
  assert.ok(row,"Missing "+action+" "+(event ?? ""));
  return row.to;
}

test("restart keeps order and repeats, with no host interleaving during closure",async()=>{
  const {g,table} = await load(editing);
  assert.deepEqual(g.kinds,["Seek","Jog"]);
  const [init] = g.starts;
  let at = take(g,init,"Defer(1)");
  at = take(g,at,"Crash");
  at = take(g,at,"Reopen");
  const same = take(g,at,"Defer(1)");
  assert.deepEqual(g.states[same].inbox,[1,1]);
  at = take(g,at,"Defer(2)");
  assert.deepEqual(g.states[at].inbox,[1,2]);
  assert.ok(!g.edges[at].some(e=>e.action.startsWith("Defer")));
  for (const action of ["Claim","Handoff(1)","Settle(1)"])
    at = take(g,at,action,action.startsWith("Settle") ? "Audio.length::Known" : undefined);
  for (const event of ["Seek","Jog"]) {
    assert.equal(g.states[at].provisional,true);
    assert.ok(g.edges[at].every(e=>["Next","Replay"].includes(e.action)));
    at = take(g,at,"Replay",event);
  }
  assert.deepEqual(g.states[at].inbox,[]);
  assert.ok(!g.states[at].provisional && g.edges[at].some(e=>e.action === "Tick"));
  const source = render(table,options);
  assert.equal(checkModel(g,source).results.length,1);
  assert.throws(()=>checkModel(g,source.replace("i <= j","i >= j")),/Unexpected TLC action|different state/);
  assert.throws(()=>checkModel(g,source.replace("Capacity == 2","Capacity == 1")),/Different reachable/);
});

const rule = `contract {
  liveness before_approval: always (pending(Checks.run_budget) ~>
    (!pending(Checks.run_budget) && !pending(Checks.run_compliance) && !seen(Approve)))
}`;

test("a point before handling approval can disappear between Payout commits",async t=>{
  const {dir} = fixture(t,"");
  const policy = join(dir,"observe.policy");
  writeFileSync(policy,rule);
  const {g,table} = await load(payout,{policy});
  const claimed = properties(table,2).filter(q=>q.id === "policy/before_approval");
  assert.deepEqual(claimed.map(q=>!!q.assumeReplies),[false,false,true,true]);
  assert.deepEqual(claimed.map(q=>response(g,q).counterexample),[false,true,false,true]);
  const plain = schedule(table,{ordered:true});
  assert.deepEqual(claimed.map(q=>response(plain,q).counterexample),[false,false,false,false]);
  const hidden = g.states.filter(s=>s.provisional && g.cells[s.pc].tag === "WaitingApproval");
  const before = s=>g.cells[s.pc].responses.includes("policy/before_approval");
  assert.ok(hidden.some(s=>s.inbox.length === 2 && before(s)));
  // A first invalid approval can stay in the same tag but has been handled.
  assert.ok(hidden.some(s=>s.inbox.length === 1 && !before(s)));
  assert.ok(hidden.filter(s=>s.inbox.length === 2).every(before));
});

test("invalid then valid approval publishes once and a late abort restores both inputs",async t=>{
  const {dir} = fixture(t,"");
  const policy = join(dir,"observe.policy");
  writeFileSync(policy,rule.replace("contract {",`contract {
  witness before_input: !pending(Checks.run_budget) && !pending(Checks.run_compliance) && !seen(Approve)
  witness paid: view(v1) == "Paid"`));
  const {u,g} = await load(payout,{policy});
  u.deferredHistories = [];
  const rows = await transactions(u,g,dir);
  const row = rows.find(r=>r.size === 2 && r.end === "Paid");
  assert.ok(row,JSON.stringify(rows));
  assert.deepEqual(rows.map(r=>r.status),Array(4).fill("replayed"));
  assert.equal(row.correspondence.status,"matched");
  assert.deepEqual(row.states,["WaitingApproval","WaitingApproval","Paying"]);
  assert.deepEqual([row.before,row.after,row.restored],[2,5,2]);
  const trace = "model/group-"+row.index;
  const hits = id=>u.report.questions.find(q=>q.id === "policy/"+id).executions
    .filter(e=>e.trace.startsWith(trace)).map(e=>[e.trace,e.stage,e.state]);
  assert.deepEqual(hits("before_input"),[[trace+"/reference","publication","WaitingApproval"],
    [trace,"decision inside commit","WaitingApproval"]]);
  assert.deepEqual(hits("paid"),[[trace+"/reference","publication","Paid"],[trace,"publication","Paid"]]);
  const visible = row.differences.find(d=>d.key === "Live_before_approval");
  assert.equal(visible.unansweredCommit,1);
  assert.deepEqual(visible.hidden,[{state:"WaitingApproval",revision:3,trigger:false,response:true}]);
  assert.ok(rows.every(r=>r.differences.every(d=>d.key !== "Live_approval_eventually_finishes")));
  const {committed:a,rollback:b} = JSON.parse(readFileSync(join(dir,row.file)));
  assert.ok(a.reopened && b.reopened && b.aborted);
  assert.deepEqual(b.groups[0].prior,b.end);
  assert.deepEqual(a.groups[0].prior,b.groups[0].prior);
  assert.equal(b.end.inbox.length,2);
  assert.equal(a.end.inbox.length,0);
  assert.equal(a.groups[0].observations,3);
  assert.equal(b.groups[0].observations,0);
  assert.deepEqual(a.steps.map(s=>s.phase),["Step","Replay","Replay"]);
  assert.equal(a.end.commands.filter(c=>c.kind === "Bank.bank_payout").length,1);
  assert.ok(!b.end.commands.some(c=>c.kind === "Bank.bank_payout"));
  const queued = a.groups[0].prior.inbox.map(r=>JSON.parse(r.event_json));
  assert.notDeepEqual(queued[0].payload,queued[1].payload);
  assert.deepEqual(a.groups[0].decisions.slice(1).map(d=>d.event),queued);
  const {run} = u.deferredHistories.find(h=>h.trace === trace);
  const cuts = await checkpoints(dir,u.p,run);
  const partial = cuts.find(c=>c.image.commands.filter(k=>k.status === "Dispatched").length === 1 &&
    c.image.owners[0].state.tag === "Checking");
  assert.deepEqual(partial.image.inbox,a.groups[0].prior.inbox);
  assert.equal(partial.image.timers[0].due_at_ms,30000);
  assert.equal(partial.image.owners[0].version,2);
  const released = cuts[cuts.indexOf(partial)+1];
  assert.equal(released.image.owners[0].version,5);
  assert.equal(released.image.inbox.length,0);
  assert.deepEqual(released.action.steps.map(s=>s.phase),["Step","Replay","Replay"]);
  assert.ok(!cuts.some(c=>[3,4].includes(c.image.owners[0].version)));
  const bad = structuredClone(run);
  bad.actions.find(a=>a.inbox.length === 2).inbox.reverse();
  await assert.rejects(checkpoints(fixture(t,"").dir,u.p,bad),/Different old queue/);
  delete bad.actions;
  assert.throws(()=>recordedActions(bad),/Missing actual queue arrivals/);
  const start = a.run.history.find(h=>h.queued);
  start.queued.reverse();
  const changed = matchHistory(u,g,a.run);
  assert.equal(changed.status,"mismatch");
  assert.equal(changed.reason,"changed queued input");
  assert.equal(correspondenceFailures({transactions:[{index:4,correspondence:changed}]})[0].id,"model/group-4");
  assert.equal(correspondenceFailures({transactions:[{index:2,status:"mismatch",reason:"veto"}]})[0].reason,"veto");
});

test("mixed events, repeated entries and a different protocol use the same FIFO reader",async()=>{
  const {g,u} = await load(editing);
  const candidates = groups(g);
  const observed = new Set();
  for (const c of candidates.filter(c=>c.size === 2)) {
    const ref = await reference(u,g,c);
    assert.ok(ref.run,ref.reason);
    const a = await deliverEarly(u.p,ref);
    assert.equal(matchHistory(u,g,a.run).status,"matched");
    assert.ok(!visibility(u,g,a.run).differences.length);
    observed.add(a.groups[0].decisions.slice(1).map(d=>d.event.kind).join(" "));
    const partial = structuredClone(a.run);
    partial.history[c.first+1].replay = false;
    assert.equal(matchHistory(u,g,partial).reason,"transaction boundary");
  }
  assert.deepEqual(observed,new Set(["Seek Jog","Jog Seek","Seek Seek","Jog Jog"]));
  const other = await load(path("exp9-field-recalls/main"));
  const rows = await transactions(other.u,other.g,undefined,{limit:4});
  assert.equal(rows.filter(r=>r.status === "replayed" && r.restored === 2).length,4);
  assert.ok(rows.some(r=>r.status === "skipped" && r.reason === "transaction budget"));
});

test("a terminal stops the scan and preserves the untouched suffix on reopen",async()=>{
  const {u,g} = await load(path("greenhouse/garden"));
  const c = groups(g).find(c=>c.size === 1);
  const ref = await reference(u,g,c);
  assert.ok(ref.run,ref.reason);
  const at = ref.guide[c.first+1].queuedAt;
  const kind = ref.guide[c.first+1].event;
  ref.posted = [{at,kind,handled:c.first+1},{at,kind}];
  const a = await deliverEarly(u.p,ref);
  assert.ok(a.reopened);
  assert.equal(a.groups[0].prior.inbox.length,2);
  assert.equal(a.end.inbox.length,1);
  assert.equal(a.run.remainingInbox.length,1);
  assert.equal(matchHistory(u,g,a.run).status,"matched");
  const terminal = g.states.filter(s=>s.inbox.length && g.cells[s.pc].terminal);
  assert.ok(terminal.length && terminal.every(s=>!s.provisional));
  a.run.remainingInbox = [];
  assert.equal(matchHistory(u,g,a.run).reason,"different remaining queue");
});

const transfer = path("exp12-transfer/original");

test("a queued scan cannot expire the offer in the transaction that creates it",async()=>{
  const {u,g,table} = await load(transfer);
  const c = groups(g).find(c=>c.size === 2 && c.guide.at(-1).to === "Finished");
  assert.ok(c && !(await reference(u,g,c)).run);
  const a = separateGuide(u,table,c.guide);
  assert.deepEqual(a.replays,[2,3]);
  assert.ok(a.proof.expected.every(x=>x === "unsat"));
  assert.ok(JSON.stringify(a.splits).includes("@sample"));
  // The same decisions are possible as ordinary later inputs. The cut
  // certificate must fail without the equal-clock premises.
  assert.equal(separate(u,table,a.rows).search.answer,"unsat");
  assert.throws(()=>checkCuts(u,table,a.rows,a.cuts),/Invalid path separator/);
  const {table:next} = await finite(u,undefined,{splits:a.splits});
  const {excluded,proof} = replayScope(u,next);
  const steps = u.model.steps.map((s,i)=>i ? s : {...s,post:{...s.post,"@sample":"0"}});
  assert.throws(()=>replayScope({...u,model:{...u.model,steps}},next),/not updated/);
  assert.ok(excluded.length && excluded.every(n=>proof.expected[proof.obligations.indexOf("same-sample/"+n)] === "unsat"));
  assert.throws(()=>refinement(table,next,a.rows,a.replays),/can still take/);
  assert.equal(refinement(table,next,a.rows,a.replays,excluded).firstExcluded,4);
  const params = {...options,freshOnly:excluded};
  const refined = schedule(next,params);
  const trace = groups(refined);
  assert.equal(trace.length,4);
  assert.ok(trace.every(c=>c.guide.at(-1).to !== "Finished"));
  assert.ok(refined.edges.flat().some(e=>e.action === "Caller" &&
    excluded.includes(refined.states[e.to].last[0]) && refined.cells[refined.states[e.to].pc].tag === "Finished"));
  const source = render(next,params);
  assert.equal(checkModel(refined,source).results.length,1);
  assert.throws(()=>checkModel(refined,render(next,options)),/TLC action|different state|Different reachable/);
});

test("reversing the deadline makes the early scanner expire in the actual store",async t=>{
  const {file} = fixture(t,readFileSync(transfer,"utf8").replace("now >= offer.deadline","now < offer.deadline"));
  const {u,g} = await load(file);
  const c = groups(g).find(c=>c.size === 1 && c.guide.at(-1).to === "Finished");
  assert.ok(c);
  assert.equal(separateGuide(u,g.table,c.guide).search.answer,"unsat");
  const ref = await reference(u,g,c);
  assert.ok(ref.run,ref.reason);
  const {run} = await deliverEarly(u.p,ref);
  assert.equal(run.state.tag,"Finished");
  assert.ok(JSON.stringify(run.state).includes("Expired"));
  assert.equal(matchHistory(u,g,run).status,"matched");
  run.history[c.first+1].input.atMs++;
  assert.equal(matchHistory(u,g,run).reason,"clock change inside replay");
});

test("an infeasible return at full stock reveals a longer transaction after a loan",async()=>{
  const {u} = await load(path("automatic/headsets/desk"));
  const result = await temporal(u,undefined,options);
  assert.equal(result.prior.length,1);
  const old = result.prior[0];
  assert.ok(old.transactions.some(t=>t.status === "unresolved" && t.from === "Returning"));
  assert.ok(old.separation.some(s=>s.claim.startsWith("group-") && s.splits));
  assert.equal(result.comparison.firstExcluded,2);
  const row = result.transactions.find(t=>t.from === "Returning");
  assert.equal(row.status,"replayed",row.reason);
  assert.equal(row.correspondence.status,"matched");
  assert.deepEqual(row.events,["Close"]);
  assert.equal(row.before,4);
  assert.equal(row.after,6);
  assert.equal(row.end,"Closed");
});

test("a third rollback preserves the first two releases in the same recall history",async t=>{
  const {u,g} = await load(path("exp9-field-recalls/main"));
  const c = groups(g).find(c=>c.size === 1 && c.guide[c.first].event === "Crew.dispatch::Issued" &&
    c.guide.at(-1).event === "Move");
  const [start,notice,reply,move] = c.guide;
  const guide = [start];
  for (let n=0;n<3;n++) {
    guide.push(notice,{...reply,retired:n},{...move,queuedAt:guide.length+1});
  }
  const ref = await reference(u,g,{...c,guide,posted:undefined,extended:guide});
  assert.ok(ref.run,ref.reason);
  const a = await deliverEarly(u.p,ref);
  const b = await deliverEarly(u.p,ref,{abort:true});
  assert.ok(a.reopened && b.reopened);
  assert.equal(matchHistory(u,g,a.run).status,"matched");
  assert.deepEqual(a.groups.map(x=>x.prior),b.groups.map(x=>x.prior));
  assert.deepEqual(a.groups.map(x=>x.prior.state[0].ver),[2,5,8]);
  assert.deepEqual(a.groups.map(x=>x.observations),[2,2,2]);
  assert.deepEqual(b.groups.map(x=>x.observations),[2,2,0]);
  assert.equal(a.end.state[0].ver,10);
  assert.equal(a.end.inbox.length,0);
  assert.deepEqual(b.end,b.groups[2].prior);
  assert.equal(b.end.inbox.length,1);
  assert.equal(a.end.consumed.filter(r=>r.event_id.startsWith("queued-")).length,3);
  const cuts = await checkpoints(fixture(t,"").dir,u.p,a.run);
  assert.deepEqual(cuts.filter(c=>c.action.steps?.some(s=>s.phase === "Replay"))
    .map(c=>c.image.owners[0].version),[4,7,10]);
  const lost = structuredClone(a.run);
  delete lost.history[5].queued;
  assert.equal(matchHistory(u,g,lost).status,"mismatch");
});

test("an older input can remain deferred while a later one releases it",async t=>{
  const {file} = fixture(t,`module Mill
version 1
event { Unload Cut Start }
states v1 { Off Ready Open terminal Empty }
machine Mill() {
  init() => enter Off
  state Off {
    defer Unload, Cut
    on Start => enter Ready
  }
  state Ready {
    defer Unload
    ignore Start
    on Cut => enter Open
  }
  state Open {
    ignore Cut, Start
    on Unload => enter Empty
  }
}`);
  const {u,g} = await load(file);
  const choices = groups(g).filter(c=>c.guide.at(-1).to === "Empty" && c.size === 2);
  assert.equal(choices.length,2);
  const c = choices.find(c=>c.posted[0].kind === "Unload");
  assert.deepEqual(c.posted.map(p=>p.handled),[3,2]);
  const ref = await reference(u,g,c);
  assert.ok(ref.run,ref.reason);
  const a = await deliverEarly(u.p,ref);
  assert.deepEqual(a.groups[0].prior.inbox.map(row=>JSON.parse(row.event_json).kind),["Unload","Cut"]);
  assert.deepEqual(a.steps.map(s=>s.event),["Start","Cut","Unload"]);
  const cuts = await checkpoints(fixture(t,"").dir,u.p,a.run);
  assert.deepEqual(cuts.map(c=>c.action.input.event?.kind),[undefined,"Unload","Cut","Start"]);
  assert.deepEqual(cuts.map(c=>c.image.inbox.length),[0,1,2,0]);
  assert.equal(matchHistory(u,g,a.run).status,"matched");
  const b = await deliverEarly(u.p,ref,{abort:true});
  assert.deepEqual(b.end,a.groups[0].prior);
});
