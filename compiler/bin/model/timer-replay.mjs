// A source path is an input suggestion only. Do not compare an arbitrary
// old instant to a new alarm or a retired firing to the current state.
// Read each active generation and the corresponding value from SQLite.
import { ContractError } from "../../../runtime/src/index.ts";
import { candidates } from "./compare-probe.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

function goals(questions) {
  const changes = [], examples = [];
  for (const { timer,field,arms,stays } of questions) {
    for (const { h,r,expected,saved } of [...arms,...stays]) {
      const phase = !r.entered ? "stay" : h.from === r.to ? "rearm" : "arm";
      const proof = r.entered ? field.arm : field.stay;
      if (expected && saved && proof.status !== "proved") {
        for (const [want,op] of [["earlier","<"],["later",">"]])
          changes.push({ h,goal:"(and " + r.when + " (" + op + " " + expected + " " + saved + "))",
            target:{ timer,field,phase,want } });
      }
      examples.push({ h,goal:r.when,target:{ timer,field,phase } });
    }
  }
  return [...changes,...examples];
}

const instant = (state,name) => name.split(".").slice(1).reduce((o,k) => o[wireKey(k)],state.value);
const order = (a,b) => a < b ? "earlier" : a > b ? "later" : "match";
const observed = ({ field,phase,want }) => want ? field[want] : field.observed?.[phase];

function history(run) {
  return run.trace.filter(s => s.input).map(s => ({ atMs:s.atMs,...s.input }));
}

async function confirm(p,path,timer) {
  return scriptedRun(p,async run => {
    let last, before;
    for (const step of path) {
      await commitStep(run,step);
      const state = run.state();
      requireThat(same(state,step.frame.state),"Different stored state");
      const active = run.store.findDueTimers("sample",Number.MAX_SAFE_INTEGER);
      const actual = active.map(t => ({ name:t.name,due:t.dueAtMs }));
      if (!same(actual,step.frame.timers))
        return { disagreement:{ expected:step.frame.timers,actual,trace:history(run) } };
      before = last;
      last = { state,alarm:active[0],atMs:step.input.atMs };
    }
    const { alarm,state,atMs } = last;
    requireThat(state.tag === timer.state && alarm?.name === timer.event,"No matching active timer");
    const prior = before?.state.tag === state.tag ? before : undefined;
    // A release and all resulting FIFO replays commit in one transaction.
    // A stored difference at the end need not have existed at the arm.
    const replayed = path.at(-1).steps.slice(1).map(s => ({ event:s.event,state:s.state }));
    const phase = replayed.length ? "replay" : !prior ? "arm" : prior.alarm?.timerId === alarm.timerId ? "stay" : "rearm";
    return { alarm,state,atMs,prior,phase,replayed,trace:history(run) };
  },{ startMs:path[0].input.atMs });
}

function remember(result,timer,example) {
  const { phase,alarm:{ timerId,dueAtMs },prior,atMs,state,trace,replayed } = example;
  let index;
  for (const field of timer.fields) {
    const instantMs = instant(state,field.name);
    requireThat(Number.isSafeInteger(instantMs),"Missing stored instant");
    const relation = order(dueAtMs,instantMs);
    const before = prior?.alarm && { timerId:prior.alarm.timerId,
      dueAtMs:prior.alarm.dueAtMs,instantMs:instant(prior.state,field.name) };
    const conflict = phase === "stay" ? field.stay.status === "proved" && instantMs !== before.instantMs :
      field.arm.status === "proved" && relation !== "match" && (phase !== "replay" || field.stay.status !== "open");
    field.observed ??= {};
    if (!conflict && field[relation] && field.observed[phase]) continue;
    index ??= result.traces.push(trace)-1;
    const evidence = { phase,atMs,timerId,dueAtMs,instantMs,...(before && { before }),trace:index };
    if (replayed.length) evidence.replayed = replayed;
    field.observed[phase] ??= evidence;
    field[relation] ??= evidence;
    if (conflict) {
      field.status = "disagreement";
      field.conflict = evidence;
    }
  }
}

export async function replayTimers(compiler,file,p,plan,questions,result,gaps) {
  const { explored:x,bounds } = result;
  const full = () => result.disagreement || x.decisions >= bounds.decisions || x.replays >= bounds.replays;
  let ordinary;
  const tried = new Set();
  async function visit({ steps,target }, frame, index, path) {
    const step = steps[index];
    if ((frame?.state.tag ?? null) !== step.from) return;
    // A defer has no explicit source handler. Try firing the pending
    // timer first, letting the ordinary transition release its FIFO.
    const first = frame?.timers[0];
    if (first && p.machine.source.states[step.from].defer.includes(first.name) &&
        !p.machine.inputs.timers.has(step.event) && path.length + steps.length - index < bounds.steps) {
      const [input] = inputsFor(p,{ event:first.name,fields:{} },frame,gaps);
      if (input && input.atMs-path[0].input.atMs <= bounds.elapsedMs && !full()) {
        x.decisions++;
        const fired = decision(p,frame,input);
        if (fired.steps[0]?.deferred)
          await visit({ steps,target },fired.frame,index,[...path,{ input,...fired }]);
      }
    }
    // Try solver values first. Also try independent typed samples and
    // the comparison probes for opaque helpers on the same event.
    const seeds = inputsFor(p,step,frame,gaps);
    seeds.push(...inputsFor(p,{ ...step,fields:{ now:step.fields.now } },frame,gaps));
    for (const { input,execute } of candidates([p],seeds,bounds.probes)) {
      if (full() || observed(target)) return;
      const start = path[0]?.input.atMs ?? input.atMs;
      if (!Number.isSafeInteger(input.atMs) || input.atMs > bounds.maxClockMs || input.atMs-start > bounds.elapsedMs) {
        gaps.add("clock bounds"); continue;
      }
      if (!valid(p,input)) continue;
      let next;
      x.decisions++;
      try { next = execute(() => decision(p,frame,input)); }
      catch (e) {
        if (e instanceof ContractError || fault(e)) { gaps.add(e.name); continue; }
        throw e;
      }
      const last = index === steps.length-1;
      if (next.frame?.state.tag !== (last ? target.timer.state : step.to)) continue;
      const prefix = [...path,{ input,...next }];
      if (!last) { await visit({ steps,target },next.frame,index+1,prefix); continue; }
      if (!next.frame.timers.length) continue;
      const token = JSON.stringify(prefix.map(s => s.input));
      if (tried.has(token)) continue;
      tried.add(token);
      ordinary ??= await program(compiler,file,p);
      x.replays++;
      let confirmed;
      try { confirmed = await confirm(ordinary,prefix,target.timer); }
      catch { gaps.add("unconfirmed prefix"); continue; }
      if (confirmed.disagreement) { result.disagreement = confirmed.disagreement; return; }
      x.confirmed++;
      remember(result,target.timer,confirmed);
    }
  }
  for (const proposal of proposals(plan,goals(questions),result,gaps,bounds)) {
    if (!observed(proposal.target)) await visit(proposal,undefined,0,[]);
    if (result.disagreement) break;
    if (full()) { gaps.add("execution budget"); break; }
  }
}
