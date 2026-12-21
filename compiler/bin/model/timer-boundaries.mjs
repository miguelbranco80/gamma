// Which target state can a caller's handler choose before, at or after
// a saved instant? Solve for excluded tags. Only real SQLite deliveries
// establish that a particular input and order occurs in the sample.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { solve } from "./source-prefix.mjs";
import { extraDates } from "./timer-dates.mjs";
import { inputsFor, valid } from "./source-inputs.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { delta } from "./compare.mjs";
import { replay } from "./order-samples.mjs";

const bounds = { bytes:8 << 20,questions:512,payloads:2,runs:96,queries:8,elapsedMs:30*86400000 };
const when = (t,date) => t < date ? "before" : t === date ? "at" : "after";

function prove(plan,alignment,out) {
  let script = plan.smt;
  const rows = [], checks = [];
  for (const timer of alignment.timers) for (const field of timer.fields) {
    const handlers = plan.handlers.filter(h => h.from === timer.state && plan.callers.includes(h.event));
    for (const [event,group] of Map.groupBy(handlers,h => h.event)) {
      const tags = [...new Set(group.flatMap(h => h.routes.map(r => r.to)))];
      // Even a failed guard can keep a route from committing. Exclude a
      // tag only when impossible in the weaker base scalar domain.
      const zones = {};
      for (const [name,op] of [["before","<"],["at","="],["after",">"]]) {
        const c = zones[name] = { check:checks.length,possible:[],observed:0 };
        for (const tag of tags) {
          const paths = group.map(h => {
            const saved = h.vars[field.name];
            requireThat(saved && h.vars.now,"Missing timer field in handler");
            const choose = or(h.routes.filter(r => r.to === tag).map(r => r.when));
            return and([h.domain,"(" + op + " " + h.vars.now + " " + saved + ")",choose]);
          });
          script += "; " + [timer.state,event,name,field.name,tag].join(" ") +
            "\n" + isolated(or(paths));
          checks.push({ c,tag });
          requireThat(checks.length <= bounds.questions && script.length <= bounds.bytes,"Too many timer questions");
        }
      }
      rows.push({ group,field,row:{ state:timer.state,timer:timer.event,field:field.name,
        aligned:field.status === "equal",event,tags,zones,samples:[] } });
    }
  }
  if (!rows.length) return;
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length === checks.length && answers.every(a => ["sat","unsat","unknown"].includes(a)),
    "Incomplete timer boundary checks");
  for (const [i,{ c,tag }] of checks.entries()) {
    if (answers[i] !== "unsat") c.possible.push(tag);
    if (answers[i] === "unknown") c.unknown = true;
  }
  for (const { row } of rows) for (const c of Object.values(row.zones))
    c.status = !c.unknown && c.possible.length === 1 ? "conditional" : "open";
  const proof = { digest:hash(script),expected:answers,alignment:alignment.proof?.digest };
  if (out) {
    proof.file = "timer-boundaries.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  return { rows,proof };
}

function record(result,outcome) {
  const i = result.outcomes.findIndex(o => same(o,outcome));
  return i < 0 ? result.outcomes.push(outcome)-1 : i;
}

function samePrefix(common,row,e) {
  const active = common.timers[0];
  const saved = row.field.split(".").slice(1).reduce((o,k) => o[wireKey(k)],common.state.value);
  requireThat(common.timers.length === 1 && active.timerId === e.timerId && active.name === row.timer &&
    active.dueAtMs === e.dueAtMs && saved === e.instantMs,"Different active timer or instant");
  const { inputs,...prefix } = common;
  return prefix;
}

async function sample(p,plan,alignment,{ row,field,group },result,gaps) {
  const x = result.explored;
  const fresh = (...args) => { x.runs++; return replay(p,...args); };
  const sources = [field.match,field.earlier,field.later].filter(Boolean);
  for (const e of sources) {
    const path = alignment.traces[e.trace];
    const frame = { now:e.atMs,context:p.machine.extractContext(path[0].init) };
    const inputs = inputsFor(p,{ event:row.event,fields:{ now:e.atMs } },frame,gaps).filter(i => valid(p,i));
    if (!inputs.length) gaps.add("no caller sample");
    for (const { event } of inputs.slice(0,bounds.payloads)) {
      const samples = { alignmentTrace:e.trace,timerId:e.timerId,dueAtMs:e.dueAtMs,instantMs:e.instantMs,event,times:[] };
      let prefix;
      function* dates() {
        yield* new Set([e.dueAtMs,e.instantMs].flatMap(d => [d-1,d,d+1]));
        if (!prefix) return;
        const actual = { start:frame.context,saved:prefix.state.value,input:event.payload };
        const until = Math.min(Number.MAX_SAFE_INTEGER,path[0].atMs+bounds.elapsedMs);
        yield* extraDates(plan,group,row,samples,actual,e.atMs,until,result,gaps);
      }
      for (const atMs of dates()) {
        if (atMs < e.atMs || !Number.isSafeInteger(atMs) || atMs-path[0].atMs > bounds.elapsedMs) {
          gaps.add("clock bounds"); continue;
        }
        if (x.runs + 3 > bounds.runs) { gaps.add("run budget"); return; }
        const caller = { atMs,event }, base = { state:row.state,path };
        try {
          const direct = await fresh({ ...base,pair:[caller] },false);
          const origin = samePrefix(direct.common,row,e);
          prefix ??= origin;
          requireThat(same(origin,prefix),"Different starting executions");
          const step = direct.steps[0];
          const hit = step.committed?.[0];
          requireThat(step.status === "handled" && hit?.phase === "Step" && hit.atMs === atMs,"No caller step");
          const point = { atMs,saved:when(atMs,e.instantMs),due:when(atMs,e.dueAtMs),to:hit.state,outcome:record(result,direct.outcome) };
          if (!samples.times.length) row.samples.push(samples);
          samples.times.push(point);
          const zone = row.zones[point.saved];
          x.handled++;
          zone.observed++;
          if (!zone.possible.includes(hit.state)) {
            result.disagreement = { state:row.state,event,field:row.field,trace:e.trace,point };
            return;
          }
          if (zone.status === "conditional") zone.status = "forced";
          if (point.due === "before") continue;
          // Pump and caller contend for the *original* active generation.
          const timer = { atMs,event:{ kind:row.timer,timerId:e.timerId,payload:{ at:e.dueAtMs } } };
          const candidate = { ...base,pair:[timer,caller] };
          const a = await fresh(candidate,false), b = await fresh(candidate,true);
          requireThat(same(a.common,b.common) && same(samePrefix(a.common,row,e),prefix) &&
            same(b.steps[0],step),"Different event pair");
          x.compared++;
          const change = delta(a.outcome,b.outcome);
          point.order = { timerFirst:a.steps.map(s => s.status),callerFirst:b.steps.map(s => s.status),change };
          if (change) {
            x.different++;
            point.order.outcomes = [record(result,a.outcome),record(result,b.outcome)];
          }
        } catch (err) { x.skipped++; gaps.add(err.message.slice(0,180)); }
      }
    }
  }
}

export async function timerBoundaries(compiler,file,alignment,out) {
  if (!alignment?.timers?.some(t => t.fields.length)) return;
  const gaps = new Set();
  const result = { status:"unverified",bounds,outcomes:[],
    scope:"If the caller handler commits, its next tag before FIFO replay is in possible. A single conditional tag becomes forced when witnessed. Compare now to the saved instant, also the due date only while an aligned timer is active. No inference of success, admission, public result or reachability. Trusts the scalar translation and Z3.",
    samples:"Fresh SQLite traces from timer alignment. Try the same caller just before, at and after both dates, plus selected solver times. When due, try both caller and pump orders on the same timer. Outcomes index views, terminal results, live requests and emits. No priority, crash, upgrades or local-peer guarantee.",
    explored:{ runs:0,handled:0,compared:0,different:0,skipped:0,queries:0 } };
  try {
    requireThat(alignment.status === "analyzed","Need confirmed timer evidence");
    const plan = inductionPlan(compiler,file,alignment.program.digest);
    const answer = prove(plan,alignment,out);
    if (!answer) return;
    result.proof = answer.proof;
    result.handlers = answer.rows.map(x => x.row);
    const probe = await enforcedProgram(compiler,file);
    requireThat(probe.info.digest === plan.digest,"Build changed during timer proof");
    const p = await enforcedProgram(compiler,file,probe);
    result.program = p.info;
    for (const item of answer.rows) {
      await sample(p,plan,alignment,item,result,gaps);
      if (result.disagreement || gaps.has("run budget")) break;
    }
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (err) { result.error = err.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}
