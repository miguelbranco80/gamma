import assert from "node:assert/strict";
import { copyFileSync,readFileSync } from "node:fs";
import { dirname,join } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { premise,queries } from "../../compiler/bin/core/proof.mjs";
import { bind,demonstratePair } from "../../compiler/bin/core/evidence.mjs";
import { finite,validate } from "../../compiler/bin/core/finite.mjs";
import { matchHistory } from "../../compiler/bin/core/history.mjs";
import { review } from "../../compiler/bin/core/review.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { properties,render } from "../../compiler/bin/core/tla.mjs";
import { checkModel } from "../../compiler/bin/core/temporal.mjs";
import { fixture,gamma } from "./choice-cases.mjs";

const path = name=>join(import.meta.dirname,"..",name+".gamma");
const task = path("exp4-payments/payout-v2"), writer = path("exp4-payments/writer");
const publish = path("exp5-publish/publish"), indexer = path("exp5-publish/indexer");

function edited(t,file,from,to) {
  const source = readFileSync(file,"utf8");
  assert.equal(source.split(from).length,2);
  const tmp = fixture(t,source.replace(from,to));
  copyFileSync(join(dirname(file),"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  return tmp.file;
}

function pair(caller=task,worker=writer) {
  const a = structural(gamma,caller), b = structural(gamma,worker);
  prepare(a,b);
  prepare(b,a);
  certify(a);
  certify(b);
  return [a,b];
}

test("the local answer refers to the queued subject even if it differs from a saved field",t=>{
  const wrong = edited(t,task,"posting: posting","posting: authorization");
  const weak = edited(t,task," && proof.posting == item.posting","");
  for (const [file,queued,saved] of [[task,"unsat","unsat"],[wrong,"unsat","sat"],[weak,"sat","sat"]]) {
    const [{model,report}] = pair(file);
    const s = model.steps.find(s=>s.h.event === "Ledger.record::Recorded");
    const p = s.pre, n = p["@pending/Ledger.record"];
    const answer = p["input.posting"], subject = p["@request/Ledger.record/request.item.posting"];
    assert.equal(report.delivery.find(r=>r.event === s.h.event).subject,"stored when unique");
    assert.ok(answer && subject && n);
    const tries = ["true",`(= ${n} 0)`,`(distinct ${answer} ${subject})`,
      `(distinct ${answer} ${p["saved.posting"]})`,`(distinct ${s.post["@pending/Ledger.record"]} 0)`];
    const jobs = tries.map((expr,i)=>({id:"case"+i,term:`(and ${i === 1 ? "true" : premise(model,s.node)} ${s.guard} ${expr})`}));
    assert.deepEqual(queries(model.header,jobs).answers,["sat","unsat",queued,saved,"unsat"]);
  }
});

test("a veto and a valid answer preserve their separate caller histories",async()=>{
  const [a,b] = pair(publish,indexer);
  await bind(gamma,a);
  await bind(gamma,b);
  a.histories = [];
  b.histories = [];
  await demonstratePair(a,b);
  const refused = b.report.traces.find(t=>t.refused === "decision_matches" && t.published === 0 && t.waiting === 2);
  const success = b.report.traces.find(t=>t.published === 2 && t.waiting === 0 && !t.refused);
  assert.ok(refused && success);
  const caller = (trace,i)=>a.histories.find(h=>h.trace === trace.index+"/caller-"+i).run;
  for (let i=1;i<=2;i++) {
    const before = caller(refused,i), after = caller(success,i);
    assert.ok(before.reopened && after.reopened);
    assert.equal(before.state.tag,"Committing");
    assert.equal(after.state.tag,"Returned");
    assert.deepEqual(after.checkpoints.slice(0,2),before.checkpoints);
    assert.deepEqual(before.checkpoints.map(c=>c.current.version),[1,2]);
    assert.deepEqual(after.checkpoints.map(c=>c.current.version),[1,2,3]);
    const [ticket] = after.checkpoints[2].local;
    assert.equal(ticket.route[0],after.id);
    assert.deepEqual(ticket.route,after.history[2].input.route);
    assert.deepEqual(ticket.answer,after.history[2].input.event.payload);
    assert.equal(before.checkpoints[1].local[0].answer,undefined);
  }
});

test("scheduler keeps a posted ticket durable through restart until its own publication",async()=>{
  const [a,b] = pair();
  await bind(gamma,a);
  await bind(gamma,b);
  a.histories = [];
  await demonstratePair(a,b);
  const {table} = await finite(a);
  const g = schedule(table);
  assert.equal(table.shape.local.operation,"Ledger.record");
  assert.equal(table.shape.local.fair,false);
  assert.ok(!g.operations.includes(table.shape.local.operation));
  assert.ok(!properties(table).some(p=>p.assumeAnswer));
  for (const [i,s] of g.states.entries()) {
    const answer = g.edges[i].filter(e=>e.action === "Answer");
    if (g.cells[s.pc].waiting) {
      assert.ok(!s.work.some(Boolean));
      if (!s.online) assert.ok(g.edges[i].some(e=>e.action === "Reopen" && g.cells[g.states[e.to].pc].waiting));
      else assert.ok(answer.length && answer.every(e=>g.cells[g.states[e.to].pc].terminal));
    } else assert.equal(answer.length,0);
  }
  const [first,second] = a.histories.map(h=>h.run);
  for (const run of [first,second]) {
    const result = matchHistory(a,g,run);
    assert.equal(result.status,"matched",result.reason);
    assert.equal(result.decisions,4);
  }
  for (const [i,change] of [
    [3,r=>r.checkpoints[2].local[0].route = second.checkpoints[2].local[0].route],
    [4,r=>r.history[3].input.route = second.history[3].input.route],
    [4,r=>r.checkpoints[3].local[0].answer.entry += "!"],
    [4,r=>r.checkpoints[3].local[0].subject.posting += "!"]
  ]) {
    const altered = structuredClone(first);
    change(altered);
    const r = matchHistory(a,g,altered);
    assert.equal(r.status,"mismatch");
    assert.equal(r.decision,i);
  }
  const lost = structuredClone(table);
  const m = lost.moves.find(m=>m.marks.some(k=>k.startsWith("post/")));
  m.marks = m.marks.filter(k=>!k.startsWith("post/"));
  assert.throws(()=>validate(a,lost),/Omitted transition/);
  assert.throws(()=>schedule(lost),/Wrong local balance/);
  const grant = structuredClone(table);
  grant.shape.local.fair = true;
  assert.throws(()=>validate(a,grant),/changed projection/);
});

test("Payout can leave Posting while the linked Writer keeps its original caller waiting",async()=>{
  const required = ["model/Live_resolve_post","peer/model/Live_find_receipt","peer/model/drain","model/drain"];
  const report = await review(gamma,task,{peer:writer,temporal:true,required});
  assert.equal(report.status,"unverified");
  assert.deepEqual(report.failures,required.slice(2).map(id=>({id,reason:"counterexample"})));
  const [caller,worker] = report.subjects.map(u=>u.temporal);
  assert.deepEqual(caller.histories.map(r=>r.decisions),[4,4,3,3]);
  assert.ok(worker.cycles.some(c=>c.claims.includes("drain") && c.status === "replayed" && c.waiting));
  assert.ok(!caller.results.some(q=>q.assumeAnswer));
});

test("fairness is a second question after checking the open wait",async t=>{
  const {dir} = fixture(t,"");
  const out = join(dir,"paired");
  const required = ["model/fair/Live_finish_commit","model/fair/drain","peer/model/Live_check_write"];
  const report = await review(gamma,publish,{peer:indexer,temporal:true,lean:true,required,out});
  assert.equal(report.status,"met",JSON.stringify(report.failures));
  const [caller,worker] = report.subjects.map(u=>u.temporal);
  const controls = report.subjects[1].publications.filter(c=>Number.isInteger(c.trace));
  assert.deepEqual(controls.map(c=>[c.trace,c.cut]),[[1,6],[1,9]]);
  const samples = report.kernel.queues.filter(q=>Number.isInteger(q.trace));
  assert.deepEqual(samples.map(q=>[q.subject,q.trace,q.published,q.rollbacks]),[[1,0,0,1],[1,1,2,0],[1,2,0,0],[1,3,0,0]]);
  assert.deepEqual(report.kernel.queues.slice(samples.length).map(q=>[q.subject,q.trace,q.published]),
    worker.cycles.filter(c=>c.correspondence).map(c=>[1,"model/cycle-"+c.index,c.published]));
  const get = key=>caller.results.find(q=>q.key === key);
  for (const key of ["Live_finish_commit","drain"]) {
    assert.equal(get(key).status,"counterexample");
    assert.equal(get("fair/"+key).status,"holds");
    assert.equal(get("fair/"+key).assumeAnswer,"Catalog.publish");
    assert.ok(get("fair/"+key).pending > 0);
  }
  assert.equal(get("fair/termination").status,"counterexample");
  assert.equal(worker.results.find(q=>q.key === "drain").status,"counterexample");
  assert.deepEqual(caller.histories.map(r=>r.decisions),[2,2,3,3,2,2,2,2]);
  assert.ok(caller.histories.every(h=>h.status === "matched"));
  const table = JSON.parse(readFileSync(join(out,"temporal/table.json")));
  const g = schedule(table);
  const code = render(table);
  // The graph is unchanged if the fairness condition vanishes.
  const lostFairness = code.replace("WF_vars(Answer)", "TRUE");
  assert.notEqual(lostFairness,code);
  assert.throws(()=>checkModel(g,lostFairness),
    /Temporal verdict disagreement for fair/);
  const lost = edited(t,publish,"  fair Catalog.publish","");
  const [unassisted] = pair(lost,indexer);
  const simple = (await finite(unassisted)).table;
  assert.deepEqual(simple.moves,table.moves);
  assert.ok(!properties(simple).some(p=>p.assumeAnswer));
});

test("ordinary linked replay checks the first publication of both parties without TLC",async t=>{
  const c = edited(t,task,"contract {",`contract {
  witness received: in Returned && seen(Ledger.record::Recorded)
  witness saw_wait: in Recording
  invariant no_wait: always !(in Recording)
  invariant one_post: always (sent(Bank.post) <= 1)`);
  const w = edited(t,writer,"contract {",`contract {
  witness first_watch: in Watching
  invariant not_twice: always (sent(Storage.watch) <= 1)`);
  const required = ["Reach_received","Reach_saw_wait","Inv_one_post","peer/Reach_first_watch"];
  const r = await review(gamma,c,{peer:w,required});
  assert.ok(r.completed,JSON.stringify(r.failures));
  assert.deepEqual(r.failures,[{id:"program/no_wait",reason:"refuted"},
    {id:"peer/program/not_twice",reason:"refuted"}]);
  const get = (i,id)=>r.subjects[i].questions.find(q=>q.id === "program/"+id);
  for (const [label,decision] of [["no_wait",3],["saw_wait",3],["received",4]]) {
    const q = get(0,label);
    const runs = label === "received" ? [0] : [0,1];
    assert.deepEqual(q.executions.map(e=>[e.owner,e.caller,e.decision,e.trace]),
      runs.flatMap(i=>[["worker",1,decision,i],["worker",2,decision,i]]));
  }
  assert.equal(get(0,"one_post").status,"proved");
  assert.equal(get(1,"first_watch").executions[0].decision,2);
  const [failure] = get(1,"not_twice").executions;
  assert.deepEqual([failure.decision,failure.event,failure.atoms[0].observed],[3,"Storage.watch::Confirmed",2]);
});

test("a refused publication preserves earlier observations without supplying a receipt",async t=>{
  const c = edited(t,publish,"contract {",`contract {
  witness decided: seen(Catalog.publish::Decided)
  witness asked: in Committing`);
  const w = edited(t,indexer,"contract {",`contract {
  witness looked: in Looking
  witness found: seen(Repository.find::Known)`);
  const r = await review(gamma,c,{peer:w,required:["Reach_decided","Reach_asked","peer/Reach_found","peer/Reach_looked"]});
  assert.equal(r.status,"met",JSON.stringify(r.failures));
  const hits = (i,id)=>r.subjects[i].questions.find(q=>q.id === "program/"+id).executions
    .map(({trace,caller})=>[trace,caller ?? "worker"]);
  assert.equal(r.subjects[1].traces[0].refused,"decision_matches");
  assert.deepEqual(hits(0,"asked"),[[0,1],[0,2],[1,1],[1,2],[2,1],[2,2],[3,1],[3,2]]);
  assert.deepEqual(hits(1,"looked"),[[0,"worker"],[1,"worker"],[3,"worker"]]);
  assert.deepEqual(hits(1,"found"),[[1,"worker"]]);
  assert.deepEqual(hits(0,"decided"),[[1,1],[1,2]]);
  const key = r.subjects[1].questions.find(q=>q.id === "issue/Repository.apply/sent.edit.operation");
  assert.equal(key.status,"refuted");
  assert.deepEqual(key.executions[0].remaining,[2,1]);
  assert.ok(key.executions[0].firstDecision < key.executions[0].decision);
  const byTicket = field=>r.subjects[1].questions.find(q=>q.id === "ticket/Repository.apply/"+field);
  assert.equal(byTicket("sent.edit.operation").status,"proved");
  assert.equal(byTicket("repeat").status,"reached");
  for (const field of ["sent.accept","sent.observed"]) {
    const q = byTicket(field);
    assert.equal(q.status,"refuted");
    assert.deepEqual(q.executions[0].remaining,[2,2]);
    assert.equal(q.executions[0].event,"Repository.current::Head");
  }
});

test("a new head resets the comparison even when publication also issues a watch",async t=>{
  // Keep the sender guard from deciding the answer in either program.
  const base = edited(t,writer,"id == batch && item == first","item == first");
  const mutant = edited(t,base,"} else {\n        send Storage.watch(batch,",
    "} else {\n        send Storage.watch(s.head.posting,");
  const required = ["ticket/Storage.watch/repeat","ticket/Storage.watch/sent.batch"];
  const ok = await review(gamma,base,{peer:task,required});
  assert.equal(ok.status,"met",JSON.stringify(ok.failures));
  const [u] = ok.subjects;
  assert.deepEqual(u.traces.map(r=>r.published),[2,0]);
  const get = id=>u.questions.find(q=>q.id === id);
  // The first execution watched two different tickets, only the second
  // execution should establish a retry. Storage.write never repeats.
  assert.deepEqual(get(required[0]).executions.map(e=>[e.trace,e.decision]),[[1,3]]);
  assert.equal(get(required[0]).boundary,"outbox");
  assert.deepEqual(get(required[0]).executions[0].attempts,[2,3]);
  assert.equal(get("ticket/Storage.write/repeat").status,"excluded");
  assert.equal(get("ticket/Storage.write/sent.batch").status,"excluded");
  const fields = u.questions.filter(q=>q.id.startsWith("ticket/Storage.watch/sent."));
  assert.equal(fields.length,8);
  assert.ok(fields.every(q=>q.status === "proved" && q.trigger === "sat"));

  const r = await review(gamma,mutant,{peer:task,required});
  const id = required[1];
  assert.equal(r.status,"unverified");
  assert.deepEqual(r.failures,[{id,question:id,reason:"refuted"}]);
  const [e] = r.subjects[0].questions.find(q=>q.id === id).executions;
  assert.deepEqual([e.trace,e.firstDecision,e.decision,e.remaining,e.stage],[1,2,3,[2,2],"publication"]);
  assert.equal(e.event,"Storage.watch::Confirmed");
});

test("a model replay is also a concrete witness, a failed rule and a larger count",async t=>{
  const w = edited(t,writer,"contract {",`contract {
  witness third: sent(Storage.watch) == 3
  invariant few: always (sent(Storage.watch) <= 2)`);
  const {dir} = fixture(t,"");
  const out = join(dir,"recorded");
  const r = await review(gamma,w,{peer:task,required:["Reach_third"],temporal:true,out});
  assert.ok(r.completed,JSON.stringify(r.failures));
  assert.deepEqual(r.failures,[{id:"program/few",reason:"refuted"}]);
  const [u] = r.subjects;
  const [cycle] = u.temporal.cycles;
  assert.equal(cycle.status,"replayed",cycle.reason);
  const trace = "model/cycle-"+cycle.index;
  const path = join(out,"temporal",u.temporal.directory,cycle.file);
  const {evidence:{observed}} = JSON.parse(readFileSync(path));
  assert.ok(observed.reopened);
  const count = cut=>cut.commands.filter(c=>c.kind === "Storage.watch").length;
  const first = observed.checkpoints.findIndex(c=>count(c) === 3);
  assert.ok(first > 0);
  for (const id of ["third","few"]) {
    const q = u.questions.find(q=>q.id === "program/"+id);
    const [e] = q.executions;
    assert.deepEqual([e.trace,e.stage,e.decision],[trace,"publication",first+1]);
  }
  const peak = u.temporal.bounds.find(r=>r.operation === "Storage.watch");
  assert.deepEqual(peak.observed,{trace,count:count(observed.checkpoints.at(-1))});
  assert.ok(peak.observed.count >= 3);
});

test("an adapter that hears but ignores a veto fails the publication control",async t=>{
  const store = SqliteGammaStore.prototype, link = store.linkWriter;
  t.mock.method(store,"linkWriter",function(client,server,verify) {
    return link.call(this,client,server,(s,r)=>verify(s,r) || true);
  });
  const report = await review(gamma,writer,{peer:task,required:["batch/cursor"]});
  assert.equal(report.status,"unverified");
  assert.match(report.failures[0].reason,/Missing rollback for refused publication/);
});

test("a leak after the second nested caller aborts cannot hide behind the first good answer",async t=>{
  const store = SqliteGammaStore.prototype, dispatch = store.dispatchEvent;
  t.mock.method(store,"dispatchEvent",function(...args) {
    try { return dispatch.apply(this,args); }
    catch (e) {
      if (e.message === "interrupted caller publication")
        this.db.exec("UPDATE outbox SET claim_gen = claim_gen + 1 WHERE EXISTS "+
          "(SELECT 1 FROM local_calls WHERE answer_json IS NOT NULL)");
      throw e;
    }
  });
  const report = await review(gamma,indexer,{peer:publish,required:["batch/cursor"]});
  assert.equal(report.status,"unverified");
  assert.match(report.failures[0].reason,/Different durable state after interrupted publication/);
});
