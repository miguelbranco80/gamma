// The regular control sampler already found these writes. Keep a few
// prefixes privately, then require guards, live claims and two SQLite runs.
import { enforcedProgram } from "./compare-rules.mjs";
import { decision } from "./guided-replay.mjs";
import { requireThat,same } from "./load.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { program } from "./upgrade-store.mjs";
import { terminal,writeHistory } from "./write-observer.mjs";

const bounds = { operations:6,perOperation:3,steps:12,bytes:32768,inputs:48,replays:12 };

export function writeSeeds() {
  const groups = new Map(), gaps = new Set();
  function observe(step,prefix) {
    const { pending,state } = step.frame;
    if (pending.length !== 1 || pending[0].readonly || step.observation.done ||
        !step.commands.some(c => c.attemptId === pending[0].attemptId && !c.local)) return;
    const key = pending[0].kind + " in " + state.tag;
    const items = groups.get(key) ?? [];
    if (items.length >= bounds.perOperation) { gaps.add("perOperation"); return; }
    if (!items.length && groups.size >= bounds.operations) { gaps.add("operations"); return; }
    if (prefix.length > bounds.steps || Buffer.byteLength(JSON.stringify(prefix)) > bounds.bytes) { gaps.add("prefix"); return; }
    if (!items.some(p => same(p,prefix))) items.push(prefix);
    groups.set(key,items);
  }
  return { groups,gaps,observe };
}

function attempt(p,frame,input,gaps) {
  try {
    if (!valid(p,input)) return;
    const next = decision(p,frame,input);
    if (next.frame) return { ...next,input };
  } catch (e) { gaps.add(e.name); }
}

function prefixOf(p,inputs,gaps) {
  const steps = [];
  for (const input of inputs) {
    const next = attempt(p,steps.at(-1)?.frame,input,gaps);
    if (!next) return;
    steps.push(next);
  }
  const { frame } = steps.at(-1);
  const [c] = frame.pending;
  return frame.pending.length === 1 && !c.readonly &&
    (c.safeUntilMs === undefined || c.safeUntilMs > frame.now) ? steps : undefined;
}

function* callerTrials(p,frame,lost,stats,gaps) {
  const { machine } = p;
  const state = machine.source.states[frame.state.tag];
  const [active] = frame.pending;
  if (!active || frame.pending.length !== 1 || !!lost !== active.readonly) return;
  for (const event of machine.inputs.events) {
    if (!Object.hasOwn(state.on,event)) continue;
    for (const input of inputsFor(p,{ event,fields:{ now:frame.now } },frame,gaps)) {
      if (stats.inputs >= bounds.inputs) { gaps.add("inputs"); return; }
      stats.inputs++;
      const last = attempt(p,frame,input,gaps);
      if (!last || !machine.terminalTags.has(last.frame.state.tag) || last.steps.length !== 1 ||
          last.steps[0].ignored || last.steps[0].deferred) continue;
      const plan = { lost,last };
      yield { key:[active.kind,frame.state.tag,event,last.frame.state.tag],before:plan,after:plan,kind:"caller" };
      break;
    }
  }
}

// An ordinary reply's name tells us nothing about a recipient commit.
// Try the explicit hypothesis that this reply leaves its table empty.
function* answerTrials(p,frame,lost,stats,gaps) {
  const crash = terminal(p,lost.frame.state);
  const [write] = frame.pending;
  for (const event of p.machine.inputs.replies) {
    if (event.split("::")[0] !== write.kind || /::(Expired|UncertainCrash|TimedOut)$/.test(event)) continue;
    for (const input of inputsFor(p,{ event,fields:{ now:frame.now } },frame,gaps)) {
      if (stats.inputs >= bounds.inputs) { gaps.add("inputs"); return; }
      stats.inputs++;
      const last = attempt(p,frame,input,gaps);
      if (!last || last.steps.length !== 1 || last.steps[0].ignored || last.steps[0].deferred ||
          !p.machine.terminalTags.has(last.frame.state.tag) || !same(terminal(p,last.frame.state),crash)) continue;
      yield { key:[frame.state.tag,event,crash.tag],before:{ last },after:{ lost },kind:"answer" };
      break;
    }
  }
}

function* trials(p,frame,stats,gaps) {
  yield* callerTrials(p,frame,undefined,stats,gaps);
  const [c] = frame.pending;
  for (const tag of ["UncertainCrash","TimedOut"]) {
    const atMs = frame.now + (tag === "TimedOut" ? c.timeoutMs : 0);
    const event = { kind:c.kind + "::" + tag,attemptId:c.attemptId,claimGen:1 };
    if (tag === "UncertainCrash") event.payload = { attemptId:c.attemptId };
    if (!Number.isSafeInteger(atMs) || !p.machine.inputs.replies.has(event.kind)) continue;
    const lost = attempt(p,frame,{ event,atMs },gaps);
    if (!lost || lost.steps.length !== 1 || lost.steps[0].ignored || lost.steps[0].deferred) continue;
    if (p.machine.terminalTags.has(lost.frame.state.tag)) yield* answerTrials(p,frame,lost,stats,gaps);
    else yield* callerTrials(p,lost.frame,lost,stats,gaps);
  }
}

async function pair(p,prefix,test,stats) {
  stats.replays++;
  const a = await writeHistory(p,prefix,test.before,false);
  stats.replays++;
  const b = await writeHistory(p,prefix,test.after,true);
  requireThat(same(a.start,b.start) && same(a.write,b.write) && same(a.ending,b.ending),
    "Different initial handoffs or terminal answers");
  const ignoreRecords = ({ records,...rest }) => rest;
  if (test.kind === "caller")
    requireThat(same(ignoreRecords(a.history),ignoreRecords(b.history)),"Different caller histories");
  return { kind:test.kind,start:a.start,write:a.write,ending:a.ending,
    noRecord:a.history,recorded:b.history };
}

export async function writeOutcomes(compiler,file,digest,seeds) {
  const { groups,gaps } = seeds;
  if (!groups.size) return;
  const explored = { groups:groups.size,prefixes:0,inputs:0,replays:0 };
  const r = { status:"unverified",bounds,explored,callers:[],answers:[],
    scope:"Two fresh runs with the same write handoff. A separate SQLite recipient records that command once or stays empty. An ordinary reply paired with an empty table is hypothetical.",
    limits:"Examples with generated inputs and executable guards. One live write with no earlier handoff to that method. At most one following read. Reopen simulates loss, no process kill. No meaning assigned to events, states or records." };
  try {
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest === digest,"Program changed during write replay");
    requireThat(!p.machine.local,"Needs a bound local worker");
    r.program = p.info;
    const found = new Set();
    let ordinary;
    outer: for (const traces of groups.values()) for (const inputs of traces) {
      explored.prefixes++;
      const prefix = prefixOf(p,inputs,gaps);
      if (!prefix) continue;
      const { frame } = prefix.at(-1);
      for (const test of trials(p,frame,explored,gaps)) {
        const key = JSON.stringify([test.kind,frame.pending[0].kind,...test.key]);
        if (found.has(key)) continue;
        if (explored.replays+2 > bounds.replays) { gaps.add("replays"); break outer; }
        ordinary ??= await program(compiler,file,p);
        try {
          const sample = await pair(ordinary,prefix,test,explored);
          (test.kind === "caller" ? r.callers : r.answers).push(sample);
          found.add(key);
        } catch (e) { gaps.add(e.message.slice(0,140)); }
      }
    }
    r.status = found.size ? "sampled" : "unreached";
  } catch (e) { r.error = e.message.slice(0,240); }
  return { ...r,gaps:[...gaps] };
}

export function printWriteOutcomes(report,value) {
  if (report?.status !== "sampled") return;
  for (const { write,ending,recorded } of report.callers.slice(0,3)) {
    const [first] = recorded.inputs;
    const event = recorded.inputs.at(-1).event.kind;
    const when = recorded.read ? "After " + first.event.kind + ", " : "After handoff, ";
    const active = recorded.read?.kind ?? write.kind;
    const answer = Object.keys(ending.views).length ? value(ending.views) : value(ending.result);
    console.log("  " + when + event + " retired " + active + " → " + ending.tag + " · " + answer);
    console.log("    Same answer with zero or one " + write.kind + " record at the test recipient.");
  }
  for (const { ending,noRecord,recorded } of report.answers.slice(0,2)) {
    const ordinary = noRecord.inputs[0].event.kind, lost = recorded.inputs[0].event.kind;
    const answer = Object.keys(ending.views).length ? value(ending.views) : value(ending.result);
    const emits = same(noRecord.emits,recorded.emits) ? "" : " · emissions differ";
    console.log("  Test recipient · " + ordinary + " with no record and " + lost + " with one record");
    console.log("    Same terminal answer → " + ending.tag + " · " + answer + emits);
  }
}
