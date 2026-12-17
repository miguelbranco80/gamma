// Pair an entry alarm with the independently computed Instant saved on
// this entry. Their offsets can differ. Neither one proves delivery time.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {callerTable} from "./caller-actions.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly,decideEarly,replayEarly} from "./early-input-run.mjs";
import {eventBoundary} from "./event-boundary.mjs";
import {openingInputs,probeOpening} from "./event-opening-inputs.mjs";
import {suggestValues} from "./event-values.mjs";
import {and,or} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {launchIntervals} from "./launch-intervals.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {examples} from "./sample-values.mjs";
import {fault} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

const stamp=({evidence,...body})=>hash(JSON.stringify(body));
const expected=["sat","unsat","sat","unsat","unsat"];
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const literal=x=>x<0?"(- "+(-x)+")":String(x);

function opening(plan,p,init,launch) {
  const m=p.machine,[r]=init.routes,[caller]=plan.callers,state=r.to;
  const source=m.source.states[state];
  const [h,other]=plan.handlers.filter(x=>x.from===state && x.event===caller);
  const timer=plan.entryTimers.find(t=>t.state===state);
  const dest=plan.states.find(s=>s.tag===state);
  requireThat(plan.digest===p.info.digest && !plan.gaps.length && !m.local && !m.keyedReplies?.size &&
    !eventBoundary(p).boundary && init.event===null && init.line===m.source.init &&
    !init.ambient.bind && !init.ambient.cancel && r.entered && r.when==="true" &&
    !r.sends.length && !r.localReplies.length,"Expected a single direct start without requests");
  requireThat(source && !m.terminalTags.has(state) && p.layout.states[m.version][state]==="Instant" &&
    dest && !dest.terminal && same(dest.shape,{saved:"Instant"}) && !Object.keys(dest.slots).length &&
    r.updates.saved &&
    timer && same(timer,plan.timers.find(t=>t.state===state)) && source.timer===timer.event &&
    m.inputs.timers.has(timer.event) && Number.isSafeInteger(timer.delayMs) && timer.delayMs>=0 &&
    Object.hasOwn(source.on,timer.event) && m.inputs.events.size===1 && m.inputs.events.has(caller) &&
    h && !other && h.line===source.on[caller],
    "Incomplete opening state, alarm or caller");
  const value=suggestValues(plan,init)(r.updates.saved,"Instant");
  requireThat(value?.key==="now" && Number.isSafeInteger(value.delta??0),"No fixed initial Instant offset");
  const {live,finals,rows}=callerTable(plan,p);
  const claim={line:init.line,state,alarm:timer.event,delayMs:timer.delayMs,cutoffMs:value.delta??0,
    reactions:{live,finals,rows},
    requests:[],caller,...openingInputs(p,init,h,launch)};
  return {claim,caller:h};
}

// Rebuild the exact numeric product from the displayed bounds and compare
// both inclusions to the checked handler projections. The projections can
// drop unsupported refinements, so require the declaration proofs as well.
function certify(plan,init,caller,claim) {
  let script="; Opening of "+plan.digest+"\n"+plan.smt;
  for (const h of [init,caller]) {
    const terms=[];
    requireThat(h.domain && h.valid && same(Object.keys(h.vars).sort(),Object.keys(h.shape).sort()) &&
      new Set(Object.values(h.vars)).size===Object.keys(h.vars).length,"Incomplete opening variables");
    const actual=and([h.domain,h.valid]);
    for (const [field,v] of Object.entries(h.vars)) {
      if (["String","Bool"].includes(h.shape[field])) continue;
      const ranges=field==="now" || field==="saved" ? [[Number.MIN_SAFE_INTEGER,Number.MAX_SAFE_INTEGER]] :
        claim.bounds.find(x=>x.field===field)?.intervals;
      requireThat(ranges,"Unknown opening field "+field);
      terms.push(or(ranges.map(([a,b])=>"(<= "+literal(a)+" "+v+" "+literal(b)+")")));
      script+="; "+field+" = "+v+"\n";
    }
    script+="; "+(h.event??"init")+" L"+h.line+" · nonempty domain, then a difference in either direction?\n"+
      query(actual)+query("(xor "+actual+" "+and(terms)+")");
  }
  // The independent decision inventory verifies the entry timer and
  // absence of requests. Also compare the timer's checked overflow test
  // to the proposed due date, separately from the saved Instant.
  const [timer,other]=init.sites.filter(s=>s.kind==="timer");
  requireThat(timer?.safe && !other && timer.when==="true" && timer.label==="arm "+claim.alarm,
    "Missing timer evaluation");
  const offset=n=>"(+ "+init.vars.now+" "+literal(n)+")";
  const due="(<= "+literal(Number.MIN_SAFE_INTEGER)+" "+offset(claim.delayMs)+" "+Number.MAX_SAFE_INTEGER+")";
  const wrong=or(["(distinct "+init.routes[0].updates.saved+" "+offset(claim.cutoffMs)+")",
    "(xor "+timer.safe+" "+due+")"]);
  script+="; "+claim.state+" arms "+claim.alarm+" after "+claim.delayMs+" ms. Different saved date or timer check?\n"+
    query(and([init.domain,init.valid,wrong]));
  requireThat(solve(script,{bytes:2<<20})===expected.join("\n"),"Incomplete opening proof");
  return script;
}

function decide(p,frame,input) {
  try { return decideEarly(p,frame,input); }
  catch (e) { if (!(fault(e) || e instanceof ContractError)) throw e; }
}

async function replay(p,fresh,claim) {
  // A nonzero start distinguishes a relative delay from an absolute date.
  const startMs=37;
  const integers=claim.bounds.flatMap(r=>r.intervals.flat());
  const sample={...p,hints:{...p.hints,integers:[...integers,...p.hints.integers]},onSampleTrap(){}};
  for (const init of examples(sample,["record",p.layout.args],6)) {
    const first=decide(p,undefined,{init,atMs:startMs});
    if (!first) continue;
    const kind=claim.caller;
    for (const payload of examples(sample,p.layout.events[kind],6,[first.frame.context])) {
      const second=decide(p,first.frame,{atMs:startMs+1,event:{kind,payload,eventId:"opening"}});
      if (!second) continue;
      // Repeat with a fresh event ID while the original request is
      // outstanding. Do not mistake inbox deduplication for an ignore.
      const ignored=claim.reactions.rows.find(r=>r.kind==="ignore" && r.state===second.frame.state.tag);
      const again=ignored && decide(p,second.frame,{atMs:startMs+2,event:{kind,payload,eventId:"later"}});
      const path=again?[first,second,again]:[first,second];
      const {commits:[start,caller,later]}=await replayEarly(fresh,path,undefined,{startMs});
      checkEarly(start.decisions.length===1 && start.decisions[0].phase==="Init" &&
        first.entries[0] && start.state.tag===claim.state && start.state.value===startMs+claim.cutoffMs &&
        !start.attempts.length && !start.emits.length && start.timers.length===1 &&
        start.timers[0].name===claim.alarm && start.timers[0].due===startMs+claim.delayMs &&
        caller.decisions.length===1 && caller.decisions[0].event===kind &&
        !caller.decisions[0].ignored && !caller.decisions[0].deferred,"SQLite opening differs");
      if (again) checkEarly(later?.decisions.length===1 && later.decisions[0].ignored &&
        !later.decisions[0].deferred && later.decisions[0].event===kind && !later.emits.length &&
        same(later.state,caller.state) && same(later.views,caller.views) &&
        same(later.timers,caller.timers) && same(later.attempts,caller.attempts),"SQLite ignored event differs");
      return {start,caller,...later && {later}};
    }
  }
  throw new Error("No direct SQLite opening and caller example");
}

export async function eventOpening(compiler,file,digest,e={},out) {
  const report={digest,status:"unverified",
    scope:"Fresh starts that commit. Alarm due date and saved Instant are relative to the start clock. Required launch and caller fields, with exact integer validation sets when other fields are valid.",
    limits:"Trusts checked decisions, scalar declarations, Z3 and runtime semantics. No guarantee of successful execution, commit, alarm delivery or later state. Views and caller outcomes are SQLite examples."};
  try {
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const [init,other]=plan.handlers.filter(h=>h.from===null);
    if (other || init?.routes.length!==1 || plan.callers.length!==1 ||
      !plan.entryTimers.some(t=>t.state===init.routes[0].to)) return;
    requireThat(digest && digest===plan.digest,"Missing opening digest");
    const p=await enforcedProgram(compiler,file);
    const launch=e.launchIntervals??await launchIntervals(compiler,file,digest,out);
    report.status="open";
    if (launch?.status==="disagreement") throw new RequestMismatch(launch.error);
    const {claim,caller}=opening(plan,p,init,launch);
    const script=certify(plan,init,caller,claim);
    const fresh=await enforcedProgram(compiler,file,p);
    const example=await replay(p,fresh,claim);
    const probes=probeOpening(fresh.machine.protocol,claim,example);
    const proof={digest:hash(script),expected:[...expected],...launch && {validation:launch.evidence}};
    if (out) {
      proof.file="event-opening.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    Object.assign(report,{status:"proved",claim,proof,example,probes});
    report.evidence=stamp(report);
  } catch (e) {
    if (e instanceof RequestMismatch || e instanceof CoverageError) report.status="disagreement";
    report.error=e.message.slice(0,180);
  }
  return report;
}

export function checkedOpening(r,digest) {
  if (digest && r?.digest===digest && r.status==="proved" && r.proof?.digest &&
    same(r.proof.expected,expected) && r.example?.start && r.example.caller &&
    r.claim?.bounds?.length && r.claim.fields?.length && r.probes?.length===r.claim.fields.length && r.evidence===stamp(r)) return r.claim;
}
