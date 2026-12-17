// A new caller can retire *all* in-flight requests while leaving the
// same tag and operations. Exercise the old replies while they are
// still on time. Keep the all-routes claim separate from these samples.
import { ArithmeticError, ContractError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { commitStep, decision } from "./guided-replay.mjs";
import { inductionPlan } from "./induction.mjs";
import { requireThat, same } from "./load.mjs";
import { checkCommands, RequestMismatch, snapshot } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { program } from "./upgrade-store.mjs";

const limits = { operations:4, rounds:3, events:2 };
const kinds = frame => frame.pending.map(c=>c.kind);
const ids = frame => frame.pending.map(c=>c.attemptId);

function effect(before,after) {
  if (!after || after.state.tag!==before.state.tag || after.waiting || after.deferred.length ||
      !same(kinds(before),kinds(after)) || after.pending.some(c=>!c.readonly)) return;
  if (same(ids(before),ids(after))) return "kept";
  if (ids(after).every(i=>!ids(before).includes(i))) return "replaced";
}

// Issuing a fresh vector and entering the state are both necessary.
// Reaching this handler or successfully committing is not implied.
function rule(plan,{state,event,operations}) {
  const eligible = plan?.handlers.filter(h=>h.from===state && h.event===event.kind);
  if (eligible?.length!==1) return;
  const { line,routes,ambient } = eligible[0];
  if (ambient?.cancel===null && routes.length && routes.every(r=>r.to===state && r.entered===false && !r.sends.length))
    return {line,routes:routes.length,change:"kept",scope:"Each successful handling of this caller stays in the state, cancels no attempts and issues no requests."};
  if (!routes.length || !routes.every(r=>r.to===state && r.entered &&
      same(r.sends.map(s=>s.operation),operations) && r.sends.every(s=>s.kind==="read" && s.when==="true"))) return;
  return {line,routes:routes.length,change:"replaced",scope:"On any successful execution this caller re-enters the same state, retires the previous requests and queues these fresh reads in order."};
}

function ordinary(layout,c) {
  const replies = layout.operations[c.kind].replies;
  const name = Object.keys(replies).find(t=>replies[t]===null && !["TimedOut","Expired","UncertainCrash"].includes(t));
  if (name) return {kind:c.kind+"::"+name,attemptId:c.attemptId,claimGen:1};
}

function check(ok,reason) {
  if (!ok) throw new RequestMismatch(reason);
}

function verified(run,issued,step,settled) {
  const frame = step.frame, live = new Set(ids(frame));
  const rows = checkCommands(run,issued,step);
  check(rows.every(r=>r.status===(r.attemptId===settled ? "Settled" : live.has(r.attemptId)
    ? r.claimGen ? "Dispatched" : "Pending" : "Cancelled")) &&
    same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context) &&
    run.store.db.prepare("SELECT next_attempt_id AS n FROM envelopes WHERE id='sample'").get().n===frame.next,
    "SQLite changed state, context, requests or counter during the caller replay");
}

async function replay(p,fresh,seed) {
  const {start,state,event,change,operations} = seed;
  return scriptedRun(fresh,async run=>{
    let frame;
    const issued = [], rounds = [], trace = [];
    async function commit(input,step) {
      requireThat(step.frame && step.steps.length===1 && !step.steps[0].deferred && !step.steps[0].ignored,
        "Expected one handled step");
      await commitStep(run,{input,steps:step.steps});
      verified(run,issued,step,input.event?.attemptId);
      trace.push(input);
      frame = step.frame;
    }
    await commit(start,decision(p,undefined,start));
    requireThat(frame.state.tag===state && same(kinds(frame),operations),"Initial requests changed");
    async function claim() {
      const events = frame.pending.map(c=>ordinary(p.layout,c));
      requireThat(events.every(Boolean),"Need an ordinary reply without a payload");
      await run.claim(events);
      checkCommands(run,issued,{queued:[]});
      for (const attempt of ids(frame)) {
        const c = run.calls.find(c=>c.attemptId===attempt);
        check(c && run.store.ownsClaim(c) && c.atMs<=frame.now,"Missing active read");
      }
      return events;
    }
    function due() {
      return Math.min(...frame.timers.map(t=>t.due),...frame.pending.map(c=>
        run.calls.find(a=>a.attemptId===c.attemptId).atMs+c.timeoutMs));
    }
    for (let i=1;i<=limits.rounds;i++) {
      if (frame.timers.some(t=>t.due<=frame.now)) break;
      const old = await claim();
      if (due()<=frame.now) break;
      const atMs = Math.min(due()-1, frame.now+1);
      const input = {atMs,event:{...event,eventId:"caller-"+i}};
      const step = decision(p,frame,input);
      if (effect(frame,step.frame)!==change) break;
      const before = ids(frame);
      await commit(input,step);
      const late = [];
      if (change==="replaced") {
        const saved = snapshot(run);
        for (const reply of old) {
          const answer = {atMs,event:reply};
          const result = await run.step(answer);
          check(!result.steps.length && same(saved,snapshot(run)),
            "An answer to a retired read changed SQLite");
          late.push(reply);
          trace.push(answer);
        }
      }
      rounds.push({atMs,before,after:ids(frame),late});
    }
    if (!rounds.length) return;
    let current;
    if (operations.length===1 && frame.timers.every(t=>t.due>frame.now)) {
      const [event] = await claim();
      if (frame.now<due()) {
        const input = {atMs:frame.now,event};
        const step = decision(p,frame,input);
        if (step.frame && step.steps.length===1 && !step.steps[0].ignored && !step.steps[0].deferred) {
          await commit(input,step);
          current = {event,state:frame.state.tag,terminal:p.machine.terminalTags.has(frame.state.tag)};
        }
      }
    }
    return {state,event,operations,change,rounds,current,trace,calls:run.calls};
  },{startMs:start.atMs});
}

export function restartReads(p) {
  if (p.machine.local || !p.machine.inputs.events.size) return;
  const seeds = new Map();
  function observe(before,after,path) {
    if (!before || path.length!==2 || !path[0].init || !before.pending.length ||
        before.pending.length>limits.operations || before.pending.some(c=>!c.readonly) ||
        before.deferred.length || before.waiting || seeds.size>=limits.events) return;
    const {event} = path[1];
    if (!p.machine.inputs.events.has(event?.kind) || event.timerId || event.attemptId || seeds.has(event.kind) ||
        !Object.hasOwn(p.machine.source.states[before.state.tag].on,event.kind)) return;
    const change = effect(before,after);
    if (change && before.pending.every(c=>ordinary(p.layout,c))) seeds.set(event.kind,{
      start:path[0],state:before.state.tag,event,change,operations:kinds(before)
    });
  }
  async function check(compiler,file) {
    if (!seeds.size) return;
    const probe = await program(compiler,file);
    requireThat(probe.info.digest===p.info.digest,"Program changed before caller replay");
    const fresh = await program(compiler,file,probe);
    let plan;
    try { plan = inductionPlan(compiler,file,p.info.digest); } catch { /* Concrete replay alone is useful. */ }
    const rows = [], gaps = [];
    for (const seed of seeds.values()) {
      try {
        const sample = await replay(probe,fresh,seed);
        if (!sample) {
          gaps.push({caller:seed.event.kind,reason:"The caller did not repeat before timeout"});
          continue;
        }
        const law = rule(plan,sample);
        if (law && sample.change!==law.change) throw new RequestMismatch("SQLite disagrees with the fate of live reads in the source");
        rows.push({...sample,law});
      } catch (e) {
        if (e instanceof RequestMismatch) return {status:"disagreement",
          disagreement:{check:"caller and live replies",seed,reason:e.message}};
        if (!(e instanceof ArithmeticError || e instanceof ProtocolError || e instanceof ContractError ||
              e instanceof RefinementError)) throw e;
        gaps.push({caller:seed.event.kind,reason:e.message});
      }
    }
    return {status:rows.length ? "sampled" : "skipped",rows,gaps,limits,
      scope:"Caller immediately after start, read-only requests, fresh event IDs, simulated ordinary replies before timeout. Each law covers the source routes for successful handling only.",
      limitsOfEvidence:"No conclusion about service effects, upgrades, failure recovery or eventual completion."};
  }
  return {observe,check};
}

export function restartLines(runs,brief=false) {
  const r = runs?.restartReads;
  if (runs?.status!=="sampled" || r?.status!=="sampled") return [];
  const rows = brief ? [r.rows.find(x=>x.change==="replaced") ?? r.rows[0]] : r.rows;
  return rows.flatMap(({state,event,change,operations,rounds,current,law})=>{
    const names = operations.join(", "), ids = rounds.flatMap(t=>t.late), n = ids.length;
    const which = event.kind+" in "+state;
    const lines = [];
    if (law?.change==="kept") lines.push("Every committed "+which+" leaves live requests in place.");
    else if (law) lines.push("Every committed "+which+" retires live requests and queues "+names+" again.");
    const who = "SQLite · "+rounds.length+" × "+which;
    const then = current ? " The "+(change==="kept"?"original":"latest")+" "+current.event.kind.split("::")[1]+
      " reached "+current.state+"." : "";
    if (change==="kept") lines.push(who+" kept "+names+" in flight."+then);
    else {
      if (!law) lines.push(who+" replaced "+names+".");
      lines.push((law ? who+"." : "SQLite ·")+ " "+n+" on-time "+(n===1?"reply":"replies")+
        " to retired requests had no effect."+then);
    }
    return lines;
  });
}
