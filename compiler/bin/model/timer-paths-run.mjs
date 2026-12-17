// Find a return before the original due date. Source conditions only
// suggest examples. Run both schedules against fresh ordinary builds
// and read identities, times and retirement from SQLite.
import { ContractError } from "../../../runtime/src/index.ts";
import { candidates } from "./compare-probe.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { and, or } from "./induction-logic.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { rearm } from "./timer-rearm.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { proposals, rename } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const id = "sample";
const value = (k,f) => k.split(".").slice(1).reduce((v,key) => v[wireKey(key)],
  k.startsWith("start.") ? f.context : f.state.value);

function beforeDue(path) {
  const { target:t } = path.at(-1);
  const anchor = path.slice(0,-1).findLastIndex(({ r }) => r.entered && r.to === t.state);
  if (anchor < 0) return "false";
  const work = path.slice(anchor+1);
  const at = i => rename(path[i].h.vars.now,i);
  const start = at(anchor), end = at(path.length-1);
  const tests = ["(< " + start + " " + end + " (+ " + start + " " + t.delayMs + "))"];
  if (!work.some(({ h }) => h.from !== t.state || h.event.includes("::"))) {
    if (work.length < 2) return "false";
    // Ordinary callers only. A reset must actually be too late for
    // the value saved before the intervening stay, even when a new
    // date will pass the same guard. Do not count a second direct reset.
    tests.push(or((t.movable ?? []).map(({ field,marginMs }) => {
      const old = work[0].h.vars[field];
      return old ? "(> (+ " + end + " " + marginMs + ") " + rename(old,anchor+1) + ")" : "false";
    })));
  }
  // Try the immediately preceding send for a timeout. The runner
  // checks elapsed time against the actual adapter handoff separately.
  for (let i = 1; i < path.length; i++) {
    const event = path[i].h.event;
    if (!event.endsWith("::TimedOut")) continue;
    const sent = path[i-1].r.sends.filter(s => s.operation === event.split("::")[0]);
    if (sent.length === 1 && sent[0].timeout) tests.push("(= " + at(i) + " (+ " + at(i-1) +
      " " + rename(sent[0].timeout,i-1) + "))");
  }
  return and(tests);
}

// A deferred caller has no reaction at arrival. Try delivering the
// final caller just before entering its handling state. Demand a real
// FIFO replay at that entry, never a synthetic replay input.
function* schedules(machine,steps) {
  const [release,last] = steps.slice(-2);
  if (release?.from && machine.inputs.events.has(last.event) &&
      machine.source.states[release.from].defer.includes(last.event)) {
    yield [...steps.slice(0,-2),
      { ...last,from:release.from,to:release.from,defer:true,fields:{ ...last.fields,now:steps.at(-3).fields.now } },
      { ...release,to:last.to,replay:last.event,fields:{ ...release.fields,now:last.fields.now } }];
  }
  yield steps;
}

function active(run,row,step,rows) {
  const { frame } = step;
  const timers = run.store.findDueTimers(id,Number.MAX_SAFE_INTEGER);
  const fifo = run.store.db.prepare("SELECT event_json FROM deferred_inbox WHERE instance_id=? ORDER BY seq")
    .all(id).map(r => JSON.parse(r.event_json));
  const pending = rows.filter(r => ["Pending","Dispatched"].includes(r.status)).map(r => r.attemptId);
  if (!same(run.state(),frame.state) || !same(run.store.getContext(id),frame.context) ||
      !same(timers.map(t => ({ name:t.name,due:t.dueAtMs })),frame.timers) ||
      !same(pending,frame.pending.map(c => c.attemptId)) || !same(fifo,frame.deferred))
    throw new RequestMismatch("SQLite state, context, pending work, FIFO or active timer differs from the decision");
  if (timers.length !== 1 || timers[0].name !== row.event || frame.state.tag !== row.state) return;
  const [{ timerId,dueAtMs }] = timers;
  return { timerId,dueAtMs,atMs:frame.now,state:frame.state,pending };
}

async function observe(p,row,prefix,work,extension,cycleStart) {
  return scriptedRun(p,async run => {
    const issued = [], history = [];
    let rows;
    async function apply(step) {
      const delivered = await commitStep(run,step);
      rows = checkCommands(run,issued,step);
      history.push({ atMs:step.input.atMs,...delivered });
      if (cycleStart && history.length>=cycleStart) {
        const live=rows.filter(r=>r.status==="Pending" || r.status==="Dispatched");
        const claim=run.calls.at(-1);
        if (live.length!==1 || live[0].status!=="Pending" || live[0].claimGen!==0 ||
            live[0].attemptId!==step.frame.next-1 || (history.length>cycleStart &&
            (claim?.attemptId!==step.input.event.attemptId || claim.atMs!==history.at(-2).atMs)))
          throw new RequestMismatch("Expected immediate handoff and one fresh pending request after each reply");
      }
      return active(run,row,step,rows);
    }
    let start;
    for (const step of prefix) start = await apply(step);
    requireThat(start,"No active original timer");
    const status = t => run.store.db.prepare("SELECT status FROM timers WHERE instance_id=? AND name=? AND timer_id=? AND due_at_ms=?")
      .get(id,row.event,t.timerId,t.dueAtMs)?.status;
    const before = run.trace.length;
    const already = new Set(rows.filter(r => r.status === "Cancelled").map(r => r.attemptId));
    let replacement;
    for (const [i,step] of work.entries()) {
      replacement = await apply(step);
      if (extension && i+1 < work.length)
        requireThat(replacement?.timerId === start.timerId,"Extension did not preserve the original timer");
    }
    const steps = run.trace.slice(before).map(({ phase,event,state,atMs,deferred }) => ({ phase,event,state,atMs,deferred }));
    const cancelled = rows.filter(r => !already.has(r.attemptId) && r.status === "Cancelled")
      .map(({ attemptId,kind }) => ({ attemptId,kind,handedOff:run.calls.some(c => c.attemptId === attemptId) }));
    if (work.length) {
      requireThat(replacement && replacement.timerId > start.timerId && status(start) === "Cancelled" &&
        start.atMs < replacement.atMs && replacement.atMs < start.dueAtMs && replacement.dueAtMs > start.dueAtMs &&
        replacement.dueAtMs === replacement.atMs + row.delayMs, "Expected a later replacement before the original due date");
    }
    const first = await run.pumpAt(start.dueAtMs);
    const atOriginal = { atMs:start.dueAtMs,state:run.state().tag,events:first.map(s => s.event) };
    if (work.length) {
      requireThat(status(replacement) === "Active" && !first.some(s => s.event === row.event),
        "Replacement did not survive the original pump");
      await run.pumpAt(replacement.dueAtMs);
    }
    requireThat(status(replacement ?? start) === "Fired","Expected the selected generation to fire");
    return { history,start,steps,replacement,cancelled,atOriginal,afterFiring:run.state().tag };
  });
}

export async function replayTimerPaths(compiler,file,p,plan,groups,result,gaps) {
  const { bounds,explored:x } = result;
  const full = () => x.decisions >= bounds.decisions || x.stores+2 > bounds.stores || result.disagreement;
  const tried = new Set(), cycles = [];
  let ordinary;
  async function confirm(row,path) {
    const end = path.at(-1).frame;
    const due = f => f.state.tag === row.state && f.timers[0]?.name === row.event && f.timers[0].due;
    let index = path.slice(0,-1).findLastIndex(s => due(s.frame));
    if (index < 0 || !due(end)) return;
    const first = due(path[index].frame);
    if (end.now >= first || due(end) <= first) return;
    while (index && due(path[index-1].frame) === first) index--;
    const prefix = path.slice(0,index+1), work = path.slice(index+1);
    const start = prefix.at(-1).frame, prior = path.at(-2).frame;
    let extension;
    if (prior.state.tag === row.state && work.at(-1).steps.length === 1) for (const { field,marginMs } of row.movable ?? []) {
      const fromMs = value(field,start), toMs = value(field,prior);
      if (Number.isSafeInteger(fromMs) && Number.isSafeInteger(toMs) &&
          end.now > fromMs - marginMs && end.now <= toMs - marginMs) extension = { field,fromMs,toMs,marginMs };
    }
    if (!extension && !work.some(s => s.input.event.attemptId ||
        s.steps.some(r => r.phase === "Replay" || r.state !== row.state))) return;
    const key = JSON.stringify(path.map(s => s.input));
    if (tried.has(key)) return;
    tried.add(key);
    ordinary ??= await program(compiler,file,p);
    x.stores += 2;
    let idle,run;
    try {
      idle = await observe(ordinary,row,prefix,[]);
      run = await observe(ordinary,row,prefix,work,extension);
      requireThat(same(idle.start,run.start) && same(idle.history,run.history.slice(0,prefix.length)),"Different timer prefixes");
    } catch (e) {
      if (e instanceof RequestMismatch) result.disagreement = { event:row.event,error:e.message };
      else gaps.add(e.message.slice(0,140));
      return;
    }
    const sample = { ...run,without:idle.atOriginal,prefixLength:prefix.length };
    if (extension) sample.extension = extension;
    for (const field of [row.count,row.cutoff?.field].filter(Boolean)) {
      const initial = value(field,start), final = value(field,end);
      const invalid = field === row.count ? final >= initial :
        final > initial || end.now > initial - row.cutoff.marginMs;
      if (row.cutoff?.field === field) {
        const upperMs = initial + (row.delayMs - row.cutoff.marginMs);
        if (Number.isSafeInteger(upperMs)) sample.upperMs = upperMs;
      }
      if (invalid || !Number.isSafeInteger(initial) || !Number.isSafeInteger(final)) result.disagreement = { field,sample };
    }
    row.sample = sample;
    if (row.status==="open" && work.every(s=>s.input.event.attemptId)) cycles.push({row,prefix,work});
  }

  async function visit(row,steps,frame,path,limit) {
    const step = steps[path.length];
    if ((frame?.state.tag ?? null) !== step.from) return;
    const seeds = inputsFor(p,step,frame,gaps);
    seeds.push(...inputsFor(p,{ ...step,fields:{ now:step.fields.now } },frame,gaps));
    // If there is a proved date bound, also try to attain it. A worker
    // may claim a request later, but may never extend an existing claim.
    if (row.cutoff && path.length + 1 === steps.length) {
      const anchor = path.findLast(s => s.frame.state.tag === row.state && s.frame.timers.length)?.frame;
      if (anchor) {
        const atMs = value(row.cutoff.field,anchor) - row.cutoff.marginMs;
        if (atMs >= frame.now && atMs < anchor.timers[0].due) {
          const late = [];
          for (const seed of seeds) {
            const e = seed.event;
            if (e.timerId || /::(Expired|TimedOut|UncertainCrash)$/.test(e.kind)) continue;
            const input = { ...seed,atMs };
            if (e.attemptId) {
              const cmd = frame.pending.find(c => c.attemptId === e.attemptId);
              if (atMs - frame.now >= cmd.timeoutMs) input.claimAtMs = atMs - cmd.timeoutMs + 1;
            }
            late.push(input);
          }
          seeds.unshift(...late);
        }
      }
    }
    for (const { input,execute } of candidates([p],seeds,3)) {
      if (row.sample || full() || x.decisions >= limit) return;
      if (!valid(p,input) || !Number.isSafeInteger(input.atMs) || input.atMs > bounds.elapsedMs) continue;
      x.decisions++;
      let next;
      try { next = execute(() => decision(p,frame,input)); }
      catch (e) {
        if (!(fault(e) || e instanceof ContractError)) throw e;
        gaps.add(e.name);
        continue;
      }
      if (next.frame?.state.tag !== step.to || (step.defer && !next.steps[0].deferred) ||
          (step.replay && !next.steps.some(s => s.phase === "Replay" && s.event === step.replay))) continue;
      const prefix = [...path,{ input,...next }];
      if (prefix.length < steps.length) await visit(row,steps,next.frame,prefix,limit);
      else if (!full()) await confirm(row,prefix);
    }
  }

  const goals = groups.flatMap(({ row,entries }) => entries.map(e => ({ ...e,target:row })))
    .sort((a,b) => Number(plan.callers.includes(a.h.event)) - Number(plan.callers.includes(b.h.event)));
  for (const { steps,target } of proposals(plan,goals,result,gaps,bounds,beforeDue)) {
    for (const schedule of schedules(p.machine,steps)) {
      if (!target.sample && !full()) await visit(target,schedule,undefined,[],x.decisions+64);
    }
    if (full() || groups.every(g => g.row.sample)) break;
  }
  if (groups.some(g => !g.row.sample)) gaps.add(full() ? "timer path budget" : "no confirmed later generation");
  // A repeat consumes only leftover search budget. Keep the original
  // comparison, even if no second turn can be certified or replayed.
  for (const {row,prefix,work} of cycles) {
    if (result.disagreement || x.stores>=bounds.stores || x.decisions+work.length>bounds.decisions) break;
    try {
      const found=rearm(compiler,ordinary,row,prefix.at(-1).frame,work);
      if (!found) continue;
      const {second,...law}=found;
      x.decisions+=second.length;
      if (second.at(-1).input.atMs>bounds.elapsedMs) { gaps.add("timer repeat horizon"); continue; }
      x.stores++;
      const again=await observe(ordinary,row,[...prefix,...work],second,undefined,law.prefixLength);
      const {history,replacement}=row.sample;
      if (!same(replacement,again.start) || !same(history,again.history.slice(0,history.length)) ||
          again.replacement.dueAtMs!==replacement.dueAtMs+law.maxMs)
        throw new RequestMismatch("Different timer history on second turn");
      row.status="renewable";
      row.repeat={...law,second:again,
        scope:"From this active timer and single pending request. Dispatch each request immediately. Supply these exact replies within their individual windows. Each complete turn must take positive time and finish before the alarm.",
        limits:"No competing inputs or failures. Requires successful commits, fresh IDs and room on clocks and counters. Does not predict real answers or establish an infinite run."};
    } catch (e) {
      if (e instanceof RequestMismatch) result.disagreement={event:row.event,error:e.message};
      else gaps.add(e.message.slice(0,140));
    }
  }
}
