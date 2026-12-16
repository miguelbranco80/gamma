// Solve for a caller and a reachable prefix. Rebuild ordinarily, starting
// two fresh SQLite stores from the same inputs. One receives no more
// calls. The other receives the same event up to twice before the pump.
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const id = "sample";
const maximum = Number.MAX_SAFE_INTEGER;
const value = (field,frame) => field.split(".").slice(1).reduce((v,k) => v[wireKey(k)],
  field.startsWith("start.") ? frame.context : frame.state.value);

function active(run,row,step) {
  const { frame } = step;
  const timers = run.store.findDueTimers(id,maximum);
  const [timer] = timers;
  requireThat(timers.length === 1 && timer.name === row.event && frame.state.tag === row.state &&
    same(frame.timers,[{ name:timer.name, due:timer.dueAtMs }]) && same(run.state(),frame.state) &&
    same(run.store.getContext(id),frame.context), "Unexpected timer, state or context");
  const db = run.store.db;
  requireThat(!db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get(),"Pending FIFO");
  const pending = db.prepare("SELECT count(*) AS n FROM outbox WHERE status IN ('Pending','Dispatched')").get().n;
  requireThat(pending === frame.pending.length,"Unconfirmed work");
  return { atMs:step.input.atMs, timerId:timer.timerId, dueAtMs:timer.dueAtMs, state:frame.state, pending };
}

async function compare(p,path,row,steps) {
  return scriptedRun(p, async run => {
    const issued = [];
    for (const step of path) {
      await commitStep(run,step);
      checkCommands(run,issued,step);
    }
    const prefix = run.trace.filter(s => s.input).map(s => ({ atMs:s.atMs,...s.input }));
    const start = active(run,row,path.at(-1));
    const moves = [];
    const status = t => run.store.db.prepare("SELECT status FROM timers WHERE timer_id=? AND name=? AND due_at_ms=?")
      .get(t.timerId,row.event,t.dueAtMs)?.status;
    let last = start;
    for (const step of steps) {
      await commitStep(run,step);
      checkCommands(run,issued,step);
      const next = active(run,row,step);
      requireThat(status(last) === "Cancelled" && next.timerId > last.timerId && last.atMs < next.atMs &&
        next.atMs < last.dueAtMs && last.dueAtMs < next.dueAtMs && next.dueAtMs === next.atMs + row.delayMs,
        "Expected a later generation before the old one was due");
      moves.push(next);
      last = next;
    }
    // An alarm is only *scheduled*. Use the actual runner to find out
    // what happens at the old date, then when the replacement is due.
    const first = await run.pumpAt(start.dueAtMs);
    const atOriginal = { atMs:start.dueAtMs, state:run.state().tag, events:first.map(s => s.event) };
    if (moves.length) {
      requireThat(status(last) === "Active" && !first.some(s => s.event === row.event), "Unexpected early firing");
      await run.pumpAt(last.dueAtMs);
    }
    requireThat(status(last) === "Fired", "Pump did not fire the expected timer");
    return { prefix,start,moves,atOriginal,afterFiring:run.state().tag };
  });
}

// No date projection or state normalization. A whole-handler absence
// check excludes every clock and allocation read. Thus the same ordinary
// input returns the same state and relative timer at every legal time.
// Two finite executions alone are insufficient for this conclusion.
function closed(plan,p,row,sample,context) {
  const { start,moves,event } = sample;
  if (moves.length !== 2 || [start,...moves].some(m => m.pending || !same(start.state,m.state))) return;
  const periodMs = moves[0].atMs - start.atMs;
  if (periodMs <= 0 || periodMs >= row.delayMs || moves[1].atMs - moves[0].atMs !== periodMs) return;
  const handlers = plan.handlers.filter(h => h.from === row.state && h.event === event.kind);
  const { ambient,line } = handlers[0];
  if (handlers.length !== 1 || ambient?.clock !== null || ambient.bind !== null || ambient.cancel !== null) return;
  const { machine:m } = p, v = m.protocol;
  requireThat(m.inputs.events.has(event.kind) && !m.inputs.timers.has(event.kind), "Expected an ordinary caller");
  v.context(context);
  v.state(m.version,start.state);
  v.event(event);
  for (const at of [0,maximum-row.delayMs]) {
    const out = m.step(start.state,event,() => { throw Error("Unexpected allocation"); },at,context);
    v.decision(m.version,out,context);
    if (!out.entered || out.deferred || out.outboxCmds.length || out.emits.length ||
        out.transfers?.length || out.cancelledAttempts.length || !same(start.state,out.nextState) ||
        !same(out.timers,[{ name:row.event,delayMs:row.delayMs }])) return;
  }
  return { periodMs,line,context,
    scope:"Repeat this exact caller after each interval. The checked handler cannot read the clock or a new ID. State and context stay fixed and each call replaces the sole alarm before it is due.",
    limits:"Requires successful commits and representable clocks, versions and fresh timer IDs. No guarantee about callers, physical storage, delivery or an infinite runtime." };
}

function schedule(row,frame,seed) {
  const due = frame?.timers?.[0]?.due;
  if (!due || frame.state.tag !== row.state || frame.deferred.length || frame.waiting) return [];
  let limit = due-1;
  if (row.cutoff) limit = Math.min(due,value(row.cutoff.field,frame)-Number(row.cutoff.strict));
  if (limit <= frame.now) return [];
  const period = Math.ceil((limit-frame.now)/2);
  const times = [frame.now+period, row.cutoff ? limit : Math.min(due,frame.now+2*period)];
  return [times,...[seed,limit,frame.now+1].filter(t => t > frame.now && t <= limit).map(t => [t])];
}

export async function replayRenewals(compiler,file,plan,goals,result,gaps) {
  const { bounds,explored:x } = result;
  const full = () => x.decisions >= bounds.decisions || x.stores+2 > bounds.stores || result.disagreement;
  const p = await enforcedProgram(compiler,file);
  requireThat(p.info.digest === plan.digest,"Build changed during timer renewal analysis");
  if (p.machine.local) { gaps.add("local peer"); return; }
  for (const t of result.timers) requireThat(p.machine.source.states[t.state].timer === t.event, "Timer declaration changed");
  let ordinary;
  function tryStep(frame,input) {
    if (full() || !valid(p,input) || input.atMs > bounds.elapsedMs) return;
    x.decisions++;
    try {
      const step = decision(p,frame,input);
      if (step.frame) return { input,...step };
    } catch (e) {
      if (!(fault(e) || e instanceof ContractError)) throw e;
      gaps.add(e.name);
    }
  }
  async function confirm(row,path,event,steps) {
    ordinary ??= await program(compiler,file,p);
    x.stores += 2;
    let idle, run;
    try {
      idle = await compare(ordinary,path,row,[]);
      run = await compare(ordinary,path,row,steps);
      requireThat(same(idle.prefix,run.prefix) && same(idle.start,run.start), "Different prefixes");
    } catch (e) {
      if (e instanceof RequestMismatch) result.disagreement = {event:row.event,error:e.message};
      else gaps.add(e.message.slice(0,120));
      return;
    }
    const sample = { ...run,event,noCaller:idle.atOriginal };
    const frame = path.at(-1).frame;
    if (row.cutoff) {
      sample.cutoffMs = value(row.cutoff.field,frame);
      const latest = sample.cutoffMs - Number(row.cutoff.strict) + row.delayMs;
      if (Number.isSafeInteger(latest)) {
        sample.latestResetMs = latest;
        if (run.moves.some(m => m.dueAtMs > latest)) result.disagreement = { sample,field:row.cutoff.field };
      }
    }
    for (const field of [row.count,row.cutoff?.field].filter(Boolean)) {
      let prior = value(field,frame);
      for (const step of steps) {
        const next = value(field,step.frame);
        const fails = field === row.count ? next >= prior : next > prior ||
          step.input.atMs > prior || (row.cutoff.strict && step.input.atMs === prior);
        if (fails || !Number.isSafeInteger(prior) || !Number.isSafeInteger(next)) result.disagreement = { sample,field };
        prior = next;
      }
    }
    row.sample = sample;
    const repeat = closed(plan,ordinary,row,sample,frame.context);
    if (repeat) {
      if (row.status === "bounded") { result.disagreement = { sample,repeat }; return; }
      row.status = "renewable";
      row.repeat = repeat;
    }
  }
  async function visit(row,steps,frame,path,limit) {
    const step = steps[path.length];
    if ((frame?.state.tag ?? null) !== step.from) return;
    const seeds = inputsFor(p,step,frame,gaps);
    for (const input of seeds) {
      if (full() || row.sample || x.decisions >= limit) return;
      if (path.length+1 < steps.length) {
        const next = tryStep(frame,input);
        if (next?.frame.state.tag === step.to) await visit(row,steps,next.frame,[...path,next],limit);
        continue;
      }
      for (const times of schedule(row,frame,input.atMs)) {
        let previous = frame;
        const moves = [];
        for (const atMs of times) {
          if (atMs <= previous.now || atMs >= previous.timers[0].due) break;
          const next = tryStep(previous,{ ...input,atMs });
          if (!next || next.steps.length !== 1 || next.steps[0].deferred || next.frame.state.tag !== row.state ||
              !next.frame.timers.length || next.frame.timers[0].due <= previous.timers[0].due) break;
          moves.push(next);
          previous = next.frame;
        }
        if (moves.length && !full()) await confirm(row,path,input.event,moves);
        if (row.sample || full()) return;
      }
    }
  }
  for (const {steps,target} of proposals(plan,goals,result,gaps,bounds)) {
    if (!target.sample) await visit(target,steps,undefined,[],x.decisions+48);
    if (full() || goals.every(g => g.target.sample)) break;
  }
  if (goals.some(g => !g.target.sample)) gaps.add(full() ? "renewal budget" : "no confirmed later generation");
}
