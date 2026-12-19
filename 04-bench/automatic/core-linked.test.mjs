import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFileSync,readFileSync } from "node:fs";
import { dirname,join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { response,validateCycle } from "../../compiler/bin/core/fair.mjs";
import { bind } from "../../compiler/bin/core/evidence.mjs";
import { exercise } from "../../compiler/bin/core/pair-search.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { renderLinked } from "../../compiler/bin/core/linked-tla.mjs";
import { checkModel,interpret } from "../../compiler/bin/core/temporal.mjs";
import { jointCycles,jointPath,compareJoint } from "../../compiler/bin/core/joint-cycles.mjs";
import { matchLinked } from "../../compiler/bin/core/joint-history.mjs";
import { linked } from "../../compiler/bin/core/linked.mjs";
import { schedule } from "../../compiler/bin/core/schedule.mjs";
import { gamma,fixture } from "./choice-cases.mjs";

const file = name=>join(import.meta.dirname,"..",name+".gamma");
const task = file("exp4-payments/payout-v2"), writer = file("exp4-payments/writer");
const publish = file("exp5-publish/publish"), indexer = file("exp5-publish/indexer");

function edit(t,path,from,to) {
  const text = readFileSync(path,"utf8");
  assert.equal(text.split(from).length,2);
  const tmp = fixture(t,text.replace(from,to));
  copyFileSync(join(dirname(path),"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  return tmp.file;
}

async function programs(caller=task,worker=writer) {
  const a = structural(gamma,caller), b = structural(gamma,worker);
  prepare(a,b);
  prepare(b,a);
  certify(a);
  certify(b);
  return {a,b,g:linked(schedule((await finite(a)).table),schedule((await finite(b)).table))};
}

const failed = (g,key)=>response(g,g.claims.find(p=>p.key === key)).counterexample;

test("a caller only resumes with the oldest assigned publication, including after a restart",async()=>{
  const {g} = await programs();
  const seen = new Set();
  for (const [i,s] of g.states.entries()) {
    for (const e of g.edges[i]) {
      const t = g.states[e.to];
      if (e.action === "Crash" || e.action === "Reopen") {
        assert.deepEqual([s.queue,s.assigned,s.turn],[t.queue,t.assigned,t.turn]);
        if (s.assigned === 2) seen.add(e.action);
      }
      if (e.decline) {
        assert.deepEqual({...s,declined:!s.declined},t);
        seen.add("veto");
      }
      if (t.queue.length === 2 && s.assigned === 1 && s.queue.length === 1) {
        assert.equal(t.assigned,1);
        assert.equal(s.queue[0],t.queue[0]);
        seen.add("late");
      }
      const resumed = [1,2].filter(n=>s.queue.includes(n) && !t.queue.includes(n));
      if (t.turn === s.turn) {
        assert.deepEqual(resumed,[]);
        continue;
      }
      assert.ok(e.resume && e.row && s.assigned);
      assert.equal(e.task,s.queue[0]);
      assert.deepEqual(resumed,[e.task]);
      assert.deepEqual(t.queue,s.queue.slice(1));
      assert.equal(t.assigned,s.assigned-1);
      const other = 2-e.task;
      assert.equal(t.tasks[other],s.tasks[other]);
      assert.equal(g.task.cells[t.tasks[e.task-1]].tag,"Returned");
      seen.add(s.queue.join(""));
    }
  }
  assert.deepEqual(seen,new Set(["Crash","Reopen","late","veto","1","2","12","21"]));
  assert.equal(failed(g,"flush"),false);
  assert.equal(failed(g,"drain"),true);
  assert.equal(failed(g,"Live_resolve_post"),false);
  assert.equal(failed(g,"service/drain"),false);
});

test("fair service cannot invent a worker reply",async t=>{
  const broken = edit(t,writer,"if matches(s.head, receipt)","if s.head.posting != s.head.posting");
  const {g} = await programs(task,broken);
  assert.ok(!g.edges.flat().some(e=>e.resume));
  assert.ok(g.states.some(s=>s.assigned === 2));
  assert.equal(failed(g,"service/drain"),true);
});

test("fair local answers in a task do not carry over into its worker",async t=>{
  const {g} = await programs(publish,indexer);
  assert.equal(g.task.g.table.shape.local.fair,true);
  assert.equal(failed(g,"flush"),false);
  for (const name of ["drain","Live_finish_commit","service/drain","service/Live_finish_commit"])
    assert.equal(failed(g,name),true);
  const remove = edit(t,publish,"  fair Catalog.publish","");
  const {g:without} = await programs(remove,indexer);
  assert.deepEqual(g.states,without.states);
  assert.deepEqual(g.edges,without.edges);
  assert.deepEqual(g.claims,without.claims);
});

test("an immediate second request reuses the caller address and goes to the back",async t=>{
  const path = file("exp4-payments/payout"), src = readFileSync(path,"utf8");
  const wait = src.slice(src.indexOf("  let receipt:"),src.indexOf("  return Paid(receipt)"));
  const twice = src.replace("  return Paid(receipt)",wait.replace("let receipt:","let finalReceipt:")
    .replace("as Recording","as Again")+"  return Paid(finalReceipt)")
    .replace("Recording => Legacy","Recording | Again => Legacy")
    .replace("Looking => Current","Looking | Again => Current");
  const tmp = fixture(t,twice);
  copyFileSync(join(dirname(path),"protocol.gamma"),join(tmp.dir,"protocol.gamma"));
  const {g,a,b} = await programs(tmp.file,writer);
  const first = g.states.findIndex((s,i)=>s.assigned === 2 && s.queue[0] === 1 &&
    s.tasks.every(id=>g.task.cells[id].tag === "Recording") && g.edges[i].some(e=>e.resume));
  assert.ok(first >= 0);
  const next = g.states[g.edges[first].find(e=>e.resume).to];
  assert.equal(next.assigned,1);
  assert.deepEqual(next.queue,[2,1]);
  assert.equal(g.task.cells[next.tasks[0]].tag,"Again");
  assert.notEqual(next.turn,g.states[first].turn);
  assert.equal(failed(g,"service/drain"),false);

  await bind(gamma,a);
  await bind(gamma,b);
  a.histories = [];
  b.histories = [];
  const run = await exercise(a,b);
  assert.ok(run.reopened,run.gap);
  assert.equal(run.published,2);
  const match = matchLinked(a,b,g,run);
  assert.equal(match.status,"matched",match.reason);
  assert.equal(match.decisions,match.commits.length+2);
  assert.equal(matchLinked(a,b,g,JSON.parse(JSON.stringify(run))).status,"matched");
  const actions = [run.observed,...run.callers].flatMap(r=>r.transport.work);
  assert.equal(match.work.length,actions.length);
  assert.deepEqual(actions.map(a=>a.order).sort((a,b)=>a-b),actions.map((_,i)=>i));
  const changes = [
    r=>r.callers[0].transport.work[0].order++,
    r=>r.callers[1].transport.id=r.callers[0].id,
    r=>{
      const [a,b] = r.observed.transport.work;
      [a.order,b.order] = [b.order,a.order];
    },
    r=>r.observed.transport.work[0].revisions.pop(),
    r=>r.observed.transport.work[1].revisions[0][1]++,
    r=>r.observed.transport.work[1].revisions.push(r.observed.transport.work[1].revisions[0]),
    r=>r.queue[2].tickets.reverse(),
    r=>r.observed.checkpoints[2].headSeq++,
    r=>r.observed.history[0].input.init.head.posting += "!",
    r=>r.queue[3].tickets[1].batch = null,
    r=>r.queue[5].route = r.queue[5].tickets[1].route,
    r=>r.queue[5].tickets[1].batch = "other",
    r=>r.queue[5].accepted.ok = false,
    r=>r.queue[5].resumed.delivered.posting += "!",
    r=>r.callers[0].history.at(-1).input.atMs++,
    r=>r.queue[5].tickets.pop(),
    r=>r.queue.at(-1).tickets.pop()
  ];
  for (const change of changes) {
    const altered = JSON.parse(JSON.stringify(run));
    change(altered);
    assert.equal(matchLinked(a,b,g,altered).status,"mismatch",change.toString());
  }
  // Preserve both single-actor graphs, lose the shared second publication.
  const lost = {...g,edges:g.edges.map(edges=>edges.filter(e=>!(e.resume && e.task === 2)))};
  assert.match(matchLinked(a,b,lost,run).reason,/No joint transition/);
  assert.deepEqual(run.callers.map(c=>c.state.tag),["Again","Again"]);
  const answers = run.queue.filter(c=>c.phase === "publish");
  const [p,q,r,s] = run.queue.at(-1).tickets;
  assert.deepEqual(answers.map(a=>a.route),[p.route,q.route]);
  assert.deepEqual([r.route[0],s.route[0]],[p.route[0],q.route[0]]);
  assert.notEqual(p.route[1],r.route[1]);
  assert.notEqual(q.route[1],s.route[1]);
  assert.deepEqual(answers[0].tickets.filter(t=>!Object.hasOwn(t,"answer")).map(t=>t.route),[q.route,r.route]);
});

test("TLC must agree on both endpoints, every store transition and conditional progress",async t=>{
  for (const [x,y,answers] of [
    [task,writer,["holds","counterexample","holds","holds","holds"]],
    [publish,indexer,["holds","counterexample","counterexample","counterexample","counterexample"]]
  ]) {
    const {g} = await programs(x,y);
    const code = renderLinked(g), {dir} = fixture(t,"");
    const model = checkModel(g,code,dir);
    assert.deepEqual(model.results.map(q=>q.status),answers);
    for (const p of model.results) {
      assert.deepEqual(p.graph,{initial:1,nodes:g.states.length,edges:g.count});
      assert.ok(p.pending > 0);
      if (p.trace) {
        assert.ok(p.trace.some(v=>v.actor === "worker" && v.action === "Flush"));
        assert.ok(p.trace.slice(p.loop).every(v=>v.queue.length > 0));
      }
    }
    if (x === task) {
      const log = readFileSync(join(dir,"Answers.log"),"utf8");
      const dot = readFileSync(join(dir,"Graph.dot"),"utf8");
      const p = g.claims[1];
      assert.throws(()=>interpret(g,p,log.replace("Checking 2 branches","Checking 1 branches"),13,dot),
        /Incomplete temporal run/);
      assert.throws(()=>interpret(g,p,log,13,dot.replace('label="Crash"','label="Reopen"')),/Unexpected TLC action/);
      // Removing an assumption changes the verdict without removing a single edge.
      assert.throws(()=>checkModel({...g,claims:[g.claims[3]]},
        code.replace("WithService == Spec /\\ SF_vars(Delivered)","WithService == Spec")),
        /Temporal verdict disagreement/);
      assert.throws(()=>checkModel({...g,claims:[g.claims[0]]},
        code.replace("n == Head(queue)","n == queue[Len(queue)]")),/Incomplete temporal run|different state/);
    }
  }
});

// Exercise specific valid loops even when TLC selects a different counterexample.
function waiting(g,late) {
  let [v] = g.starts;
  const trace = [];
  function take(actor,k,event,reply=false) {
    const action = g.labels.find(l=>l?.actor === actor && l.action === k).name;
    const table = (actor ? g.task : g.writer).g.table;
    const e = g.edges[v].find(e=>e.action === action && !e.decline && !!e.resume === reply &&
      (!event || table.moves[e.row-1].event === event));
    assert.ok(e,"Unavailable action "+k+" on "+actor);
    trace.push({vertex:v,next:action});
    v = e.to;
  }
  function settle(actor,slot,event,answer) {
    take(actor,"Claim");
    take(actor,"Handoff("+slot+")");
    take(actor,"Settle("+slot+")",event,answer);
  }
  function post(n) {
    take(n,"Start");
    settle(n,1,"Approvals.check::Granted");
    settle(n,2,"Bank.post::Posted");
  }
  post(1);
  if (!late) post(2);
  take(0,"Flush");
  settle(0,1,"Storage.write::Submitted");
  if (late) post(2);
  else settle(0,2,"Storage.watch::Confirmed",true);
  take(0,"Claim");
  const loop = trace.length;
  take(0,"Handoff(2)");
  take(0,"Settle(2)","Storage.watch::TimedOut");
  take(0,"Claim");
  assert.equal(v,trace[loop].vertex);
  return {trace,loop,key:"drain"};
}

test("repeat three turns with a late admission and with one caller already answered",async t=>{
  const {g,a,b} = await programs();
  await bind(gamma,a);
  await bind(gamma,b);
  const p = g.claims.find(c=>c.key === "drain");
  for (const late of [false,true]) {
    const {dir} = fixture(t,"");
    const r = waiting(g,late);
    validateCycle(g,p,r.trace.map(e=>e.vertex),r.loop,r.trace.map(e=>e.next));
    const plan = jointPath(a,b,g,r);
    const [row] = await jointCycles(a,b,g,[r],dir);
    assert.equal(row.status,"replayed",row.reason);
    assert.deepEqual([row.period,row.count,row.published,row.waiting],[1,3,late ? 0 : 1,late ? 2 : 1]);
    assert.equal(row.correspondence.status,"matched");
    const run = JSON.parse(readFileSync(join(dir,row.file)));
    assert.ok(run.reopened);
    if (late) {
      // Allow the first watch claim only before caller two starts.
      // Both endpoint histories still fit separately. The shared log
      // requires the claim after that caller has already joined.
      const name = g.labels.find(l=>l?.actor === 0 && l.action === "Claim").name;
      let removed = 0;
      const edges = g.edges.map((es,i)=>{
        const s = g.states[i], w = g.writer.g.states[s.worker-1];
        if (!s.tasks[1] || !w || g.writer.g.table.moves[w.last[0]-1]?.event !== "Storage.write::Submitted") return es;
        const keep = es.filter(e=>e.action !== name);
        removed += es.length-keep.length;
        return keep;
      });
      assert.ok(removed);
      assert.match(matchLinked(a,b,{...g,edges},run).reason,/No joint transition for recorded Claim/);
    }
    const watch = b.report.questions.find(q=>q.id === "ticket/Storage.watch/repeat");
    const latest = watch.executions.at(-1);
    assert.deepEqual([latest.trace,latest.decision,latest.event],
      ["joint/cycle-0",late ? 3 : 4,"Storage.watch::TimedOut"]);
    assert.deepEqual(run.observed.history.slice(-3).map(h=>h.input.event.kind),
      Array(3).fill("Storage.watch::TimedOut"));
    const [one,two] = run.queue.at(-1).tickets;
    assert.equal(!!one.answer,!late);
    assert.equal(two.batch === null,late);
    assert.deepEqual(run.waiting,late ? [one.route[0],two.route[0]] : [two.route[0]]);
    compareJoint(a,b,g,plan,run);
    // Both caller histories individually still fit. Change only the
    // interleaving of their commitments in the shared history.
    run.queue[1].actor = 2;
    assert.throws(()=>compareJoint(a,b,g,plan,run),/Different actor/);
    assert.equal(matchLinked(a,b,g,run).status,"mismatch");
  }
});

test("a projected publication and a veto keep every derivation in the TLC graph",async t=>{
  // Distinguish earlier observations which disappear when a batch
  // retires. Multiple decisions can then have one visible destination.
  const changed = edit(t,writer,"contract {",`contract {
  witness uncertain: seen(Storage.write::UncertainCrash)
  invariant no_timeout: always !(seen(Storage.watch::TimedOut))`);
  const {g} = await programs(task,changed);
  const edges = g.edges.flat(), multiple = edges.filter(e=>e.multiplicity > 1);
  assert.ok(multiple.some(e=>e.decline));
  assert.ok(multiple.some(e=>e.resume && e.alternatives.length === e.multiplicity-1));
  const {dir} = fixture(t,"");
  const [p] = g.claims;
  const [q] = checkModel({...g,claims:[p]},renderLinked(g),dir).results;
  assert.deepEqual(q.graph,{initial:1,nodes:g.states.length,edges:g.count,
    derivations:edges.reduce((n,e)=>n+(e.multiplicity ?? 1),0)});
  const log = readFileSync(join(dir,q.output.file),"utf8");
  const lines = readFileSync(join(dir,"Graph.dot"),"utf8").split("\n");
  const seen = new Set();
  const repeat = lines.findIndex(line=>{
    if (!line.includes(" -> ")) return false;
    const key = line.split('",')[0];
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
  assert.ok(repeat >= 0);
  assert.throws(()=>interpret(g,p,log,0,lines.toSpliced(repeat,1).join("\n")),/Missing TLC action/);
  assert.throws(()=>interpret(g,p,log,0,lines.toSpliced(repeat,0,lines[repeat]).join("\n")),/Unexpected TLC action/);
});
