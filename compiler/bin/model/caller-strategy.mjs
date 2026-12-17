// An idle tag has no outstanding request, active alarm or deferred
// input. Prove a constructive caller action at every possible such tag.
// A move into another idle tag can still belong to an endless cycle.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {closedMoves} from "./caller-strategy-inventory.mjs";
import {strategyProof} from "./caller-strategy-proof.mjs";
import {callerExamples} from "./caller-strategy-run.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {requestChecks} from "./event-admission.mjs";
import {inductionPlan} from "./induction.mjs";
import {liveCertificate,liveWork} from "./live-work.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {solve} from "./source-prefix.mjs";

const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const empty=rows=>[...new Set(rows.filter(r=>!r.live.length).map(r=>r.tag))];

// Compose only moves with no new work. All actions can use one legal
// clock instant. On a cycle or disjoint intervals retain one move only.
function sequence(start,rules) {
  const path=[], clock={...start.clock};
  for (let r=start;r && !path.includes(r);r=rules.get(r.effect.to)) {
    // A saved deadline can change across moves. Compose fixed intervals
    // only, since deadlines in later checkpoints may differ.
    if (path.length && (clock.waitFor || r.clock.waitFor || r.effect.kind==="choice")) break;
    clock.min=Math.max(clock.min,r.clock.min);
    clock.max=Math.min(clock.max,r.clock.max);
    if (clock.min>clock.max) break;
    path.push(r);
    if (r.effect.kind!=="move") return {rules:path,clock};
  }
  return {rules:[start],clock:start.clock};
}

function outcome({rules,clock}) {
  const {kind,to}=rules.at(-1).effect;
  return {states:rules.map(r=>r.state),clock,kind,...to && {to}};
}

// Regenerate the obligations from the inventory and the proposed rules.
// The last query of each block pins the replay. No pinned sample can
// supply a premise for the earlier universal check.
export function callerStrategyCertificate(p,plan,events,requests,{digest,profiles,rows,notifications,closed}) {
  requireThat(digest && digest===p.info.digest && digest===plan.digest && digest===events.digest &&
    rows.length && same(rows.map(r=>r.rule.state),empty(profiles)),"Missing state or different source");
  const proof=strategyProof(p,events,requests), expected=["unsat"];
  requireThat(same(notifications,proof.notifications) && same(closed,closedMoves(events,rows)),
    "Changed notification inventory or closure of caller moves");
  const rules=new Map(rows.map(r=>[r.rule.state,r.rule]));
  let script="; Check the fresh work cover first. "+digest+"\n"+liveCertificate(p,plan,profiles);
  if (notifications) script+="; Possible post-commit notifications "+JSON.stringify(notifications)+"\n";
  if (closed) script+="; Structural check of every caller destination "+JSON.stringify(closed)+"\n";
  for (const {rule,example,sequence:claim} of rows) {
    requireThat(same(claim,outcome(sequence(rule,rules))),"Different continuation");
    const part=proof.certificate(rule,example);
    script+="\n(reset)\n"+part.script;
    expected.push(...part.expected);
  }
  const answers=solve(script,{bytes:16<<20}).split("\n");
  requireThat(answers.length===expected.length && answers.every(x=>x==="sat" || x==="unsat"),
    "Incomplete caller certificate");
  check(same(answers,expected),"Caller strategies and committed examples disagree");
  return {script,expected};
}

export async function callerStrategies(compiler,file,digest,work,out) {
  if (work && work.coverage!=="caller") return;
  const gaps=new Set();
  const open=(reason,extra)=>({status:"open",digest,reason,gaps:[...gaps],...extra});
  try {
    const p=await enforcedProgram(compiler,file);
    const base=work??liveWork(compiler,p);
    if (base.coverage!=="caller") return;
    requireThat(digest && p.info.digest===digest && base.digest===digest && base.status==="proved",
      "Source or live-work build differs");
    // Recheck the inductive cover. A tag can be missed by every search
    // and still require a caller action. Ignore any reported tag list.
    const original=inductionPlan(compiler,file,digest);
    const cover=liveCertificate(p,original,base.rows);
    check(hash(cover)===base.proof?.digest && same(base.proof.expected,["unsat"]),
      "Different live-work proof");
    const tags=empty(base.rows);
    requireThat(tags.length && tags.length<=12,"Need one to twelve possible idle tags");
    const plan=inductionPlan(compiler,file,digest,{events:true});
    let checks;
    const requests=()=>checks??=requestChecks(compiler,file,plan,{allRequests:true});
    const proof=strategyProof(p,plan,requests);
    const rules=new Map();
    for (const state of tags) {
      const rule=proof.propose(state,gaps);
      if (rule) rules.set(state,rule);
    }
    if (rules.size!==tags.length) return open("No uniform caller strategy established",
      {missing:tags.filter(k=>!rules.has(k))});
    const chains=new Map(tags.map(tag=>[tag,sequence(rules.get(tag),rules)]));
    const fresh=await enforcedProgram(compiler,file,p);
    // View evaluation is separate from a dispatch. A broken view cannot
    // block this transaction or contradict the strategy proof.
    const {examples,explored}=await callerExamples({...p,views:{}},{...fresh,views:{}},plan,chains,gaps);
    if (examples.size!==tags.length) return open("No idle SQLite example for every strategy",
      {missing:tags.filter(k=>!examples.has(k)),explored});
    const rows=tags.map(tag=>({rule:rules.get(tag),example:examples.get(tag),sequence:outcome(chains.get(tag))}));
    const {notifications}=proof, closed=closedMoves(plan,rows);
    const claim={digest,profiles:base.rows,rows,...notifications && {notifications},...closed && {closed}};
    const {script,expected}=callerStrategyCertificate(p,original,plan,requests,claim);
    const certificate={digest:hash(script),expected};
    if (out) {
      certificate.file="caller-strategy.smt2";
      writeFileSync(join(out,certificate.file),script,{flag:"wx"});
    }
    const report={status:"proved",...claim,explored,proof:certificate,
      scope:"At every valid unfinished idle checkpoint since a fresh start, a listed input at an allowed instant passes the generated checks and has the stated effect. Idle means no outstanding request, active timer or deferred input. Recompute copies at each call. A sequence uses one common allowed instant.",
      conditions:"Same build, intact store, ordinary host with no extra checks, no intervening input. The caller knows the referenced fields and omits the event ID. Choose a nondecreasing safe decision time within the interval, at least the waitFor field if present. Sufficient revisions, IDs, memory, serialization and SQLite capacity. Trust the compiler projections, generated runtime, atomic persistence and Z3.",
      limits:"No claim that time is available, a caller acts, a request is dispatched or a timer fires. A tag move alone can cycle forever. Terminal includes failure. No view or recipient guarantee. Samples use simulated clocks and hypothetical replies."+
        (notifications?" Notification callbacks can fail after commit. Their delivery is outside the claim.":"")+
        (rows.some(r=>r.rule.effect.kind==="choice")?" Synthetic inputs establish protocol behavior only. No authority or truth of submitted data is established.":"")};
    return {...report,evidence:stamp(report)};
  } catch (e) {
    return {status:e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified",
      digest,error:e.message.slice(0,190)};
  }
}

export function checkedCallerStrategies(r,digest) {
  const block=["sat","unsat","sat"];
  const expected=({rule})=>rule.effect.kind==="choice"?
    [...rule.facts.length?["unsat"]:[],"sat","unsat",...rule.effect.options.flatMap(()=>block)]:block;
  if (digest && r?.digest===digest && r.status==="proved" && r.evidence===stamp(r) &&
      r.proof?.digest && r.rows?.length && same(r.rows.map(row=>row.rule.state),empty(r.profiles)) &&
      same(r.proof.expected,["unsat",...r.rows.flatMap(expected)])) return r;
}

// The positive rule quantifies over every well-typed idle checkpoint of
// its tag. An independent proof of even one closed wait must agree.
// Movement entirely inside a closed group is compatible with that group.
export function callerConflict(result,digest,work) {
  const proof=checkedCallerStrategies(result,digest), exits=work?.callerExits;
  if (!proof || exits?.status!=="sampled") return;
  const closed=exits.rows.find(r=>r.closed);
  if (closed) return closed.tag;
  const group=exits.cycle?.tags;
  if (!group) return;
  const row=proof.rows.find(({rule,sequence})=>group.includes(rule.state) &&
    (sequence.kind!=="move" || !group.includes(sequence.to)));
  return row?.rule.state;
}

function when({min,max,waitFor}) {
  const lower=waitFor ?? (min>Number.MIN_SAFE_INTEGER?min+" ms":null);
  const margin=Number.MAX_SAFE_INTEGER-max;
  return (lower?" at or after "+lower:"")+(margin?" with "+margin+" ms left in the safe clock range":"");
}

export function callerStrategyLines(report,digest,short=false) {
  const proof=checkedCallerStrategies(report,digest);
  if (!proof) return [];
  const lines=["Possible caller actions at fresh idle states, with no work or deferred input pending."];
  const compact=[];
  for (const {rule,sequence} of proof.rows) {
    if (rule.effect.kind==="choice") {
      lines.push("  "+rule.state+" · "+rule.event+" can have several outcomes.");
      for (const v of rule.values) {
        const avoid=v.avoid?.map(a=>a.key.replace(".#Some","")+(a.flag?" if present":""));
        const value=avoid?"first of "+v.choose.map(x=>JSON.stringify(x)).join(", ")+
          " different from "+avoid.join(" and "):v.from??JSON.stringify(v.value);
        lines.push("    "+v.field+" = "+value);
      }
      const results=rule.effect.options.map(({effect:e})=>e.kind==="terminal"?"terminal "+e.to:
        e.to+" with "+e.requests.map(q=>q.operation).join(", ")+" queued");
      const split=rule.effect.difference;
      if (split) {
        const i=rule.effect.options.findIndex(o=>o.index===split.index);
        lines.push("    When "+split.left+" and "+split.right+" differ by more than "+
          split.moreThan+", the result is "+results[i]+". Otherwise it is "+results[1-i]+".");
      } else lines.push("    The result is "+results.join(" or ")+".");
      lines.push("    These are test inputs. A successful call says nothing about authority or accuracy.");
      continue;
    }
    const args=rule.values.map(v=>v.field.replace(/^input\./,"")+" = "+(v.from??JSON.stringify(v.value))).join(", ");
    const call=rule.event+(args?"("+args+")":"");
    const {to,kind,requests,timer}=rule.effect;
    const action=[kind==="terminal"?"terminal "+to:to,...requests.map(r=>"queue "+r.operation),
      ...timer?["arm "+timer.event]:[]].join(", ");
    const choice=rule.state+" · "+call+when(rule.clock)+" → "+action+".";
    lines.push("  "+choice);
    const text="When idle in "+choice;
    if (text.length<=117) compact.push(text);
    if (sequence.states.length>1)
      lines.push("    Following these calls can reach "+sequence.to+" in "+sequence.states.length+
        " calls at one instant"+when(sequence.clock)+".");
  }
  if (proof.closed) {
    const group=proof.closed.tags.join(" or ");
    lines.push("  While idle in "+group+", no series of caller inputs can reach a terminal state, queue a request or arm a timer.");
    const message="While idle in "+group+", callers can never finish or start work.";
    if (short && message.length<=117) return [message];
  }
  if (short) return compact.slice(0,1);
  if (proof.notifications)
    lines.push("  Notification callbacks for "+proof.notifications.map(n=>n.operation).join(", ")+" can fail after commit.");
  lines.push("  Requires access to the named fields, suitable decision times, working storage and no intervening input.");
  lines.push("  Callers may never act. A move can lead to another wait. Terminal includes failure.");
  return lines;
}
