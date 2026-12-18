// A reading aid for the same review. Never run a separate search or vote
// on the verdict here. Keep visible behavior ahead of internal facts.
import { pairedAnswerLines } from "./paired-answer.mjs";
import { pairedDecision } from "./paired-path.mjs";
import { localHighlights,ticketExamples } from "./reply-local-reads.mjs";
import { replyTotalLines } from "./reply-total-text.mjs";
import { replyBalanceLines } from "./reply-balance-text.mjs";
import { shortBalanceContrast } from "./balance-contrast-text.mjs";
import {earlierRows,priorRequestLines} from "./prior-requests.mjs";
import {priorReplyLines} from "./prior-replies.mjs";
import { launchIntervalLines } from "./launch-intervals.mjs";
import { variantSummary } from "./reply-variants.mjs";
import { assignmentSummary } from "./reply-assignments.mjs";
import { optionLines } from "./display-options.mjs";
import {callerAmountLines} from "./caller-amount-text.mjs";
import {correctionLines} from "./correction-text.mjs";
import { callerChoices } from "./caller-brief.mjs";
import { addEventRules } from "./event-brief.mjs";
import { clockTies } from "./clock-contrast-text.mjs";
import { shortIntervalContrast } from "./interval-contrast-text.mjs";
import { shortStage } from "./stage-contrast.mjs";
import { shortHandle } from "./handle-contrast.mjs";
import { shortRetry } from "./retry-contrast-text.mjs";
import { shortOrdering } from "./ordering-contrast-text.mjs";
import { shortStop } from "./stop-contrast-text.mjs";
import {terminalAmountLines} from "./terminal-amount-text.mjs";
import {receiptOriginLines} from "./receipt-origin-text.mjs";
import {offeredRecordLines} from "./offered-record.mjs";
import { recordAgreementLines } from "./record-agreement.mjs";
import { messagePairLines } from "./event-message.mjs";
import { workExclusionLines } from "./work-exclusion.mjs";
import { callerStrategyLines } from "./caller-strategy.mjs";
import { allocationBrief } from "./allocation-brief.mjs";
import { eventStopLines } from "./event-stops.mjs";
import { alarmLines } from "./blocked-alarm.mjs";
import { blockedReplyLines } from "./blocked-reply.mjs";
import { checkedJointRefusals } from "./event-multiple.mjs";
import { refusalLines as eventRefusals } from "./event-rule-text.mjs";
import { earlyInputLines } from "./early-inputs.mjs";
import { callerActionLines, readGroups } from "./caller-action-text.mjs";
import { repeatLines } from "./repeat-entry.mjs";
import { handleLines } from "./handle-answers.mjs";
import { requiredAnswers } from "./batch-origins.mjs";
import { influenceLines } from "./read-influence-text.mjs";
import { restartLines } from "./restart-reads.mjs";
import { carryLines } from "./display-carry.mjs";
import { answeredDisplays, displayLines } from "./display-fields.mjs";
import { displayProofLines } from "./display-proof.mjs";
import { readBlock } from "./reply-blocks.mjs";
import { checkedInitial } from "./start-read.mjs";
import { writerCompletionLines } from "./writer-completion.mjs";
import { finalReadLines } from "./final-reads.mjs";
import { fixedAlarmLines } from "./fixed-alarm.mjs";
import { tokenPairLines } from "./token-pairs.mjs";
import { tokenWriteLines } from "./token-writes.mjs";
import { requestComparisonLines } from "./request-comparisons.mjs";
import { recordLines } from "./event-records.mjs";
import { tableLines, matchLines } from "./reply-table-text.mjs";
import { replyRegionLines } from "./reply-regions.mjs";
import { decisionLines } from "./reply-decisions.mjs";
import { launchLines } from "./launch-fields.mjs";
import { requestValueLines } from "./request-values.mjs";
import { lostRequestLine } from "./event-work-text.mjs";
import { callerWaitLines } from "./caller-exits.mjs";
import { allRefused,refusalLines } from "./failure-guards.mjs";
import { viewFailureLines } from "./view-replay.mjs";
import { guardedLines } from "./guarded-expressions.mjs";
import { blockedExitLines } from "./blocked-exits.mjs";
import { guardLines } from "./guard-at-source-text.mjs";
import { ticketLookupLines } from "./ticket-lookups.mjs";
import { cutoffSummary } from "./cutoff-pair.mjs";
import { limitReplay } from "./bound-replay-text.mjs";
import {shortReplyContrast} from "./reply-contrasts-text.mjs";
import {shortClaimExample} from "./claim-contrast.mjs";
import {matchRuleLines} from "./match-contrast.mjs";
import { quantityLines } from "./quantity-text.mjs";
import { shortRequestLimits, shortLimitChange } from "./request-limit-text.mjs";
import { shortReplyWindows } from "./reply-window-text.mjs";
import { updateShort } from "./numeric-updates.mjs";
import { textChoiceShort } from "./text-choice.mjs";
import { scaleShort } from "./scale-law.mjs";
import { shortDispatch, shortWorkerCalls } from "./worker-calls.mjs";
import { roundShort } from "./round-law.mjs";
import { recordShort } from "./request-record-text.mjs";
import { shortEqualArguments } from "./outgoing-text.mjs";
import { choiceShort } from "./choice-law.mjs";
import { retryLines } from "./retry-handoffs.mjs";
import { afterReadShort } from "./after-read-text.mjs";
import { retryCountLines } from "./retry-counts.mjs";
import { receiptActionLines } from "./receipt-actions.mjs";
import { emptyShort } from "./empty-slots.mjs";
import { elapsedLines, eligibleLines, shortDispatchWindows } from "./issue-text.mjs";
import { issueOriginLines } from "./issue-origins-text.mjs";
import { shortRequestDates } from "./request-date-text.mjs";
import { ambiguityLines } from "./view-ambiguity.mjs";
import { alarmChoiceBrief } from "./alarm-choice-brief.mjs";
import { calculationBrief } from "./calculation-brief.mjs";
import { answerExamples } from "./answer-text.mjs";
import { echoForAnswer } from "./request-echoes.mjs";
import { receiptRequirementLines } from "./receipt-asymmetry-text.mjs";
import { receiptViewHint } from "./receipt-views-text.mjs";
import { interventionHighlight } from "./receipt-intervention-text.mjs";
import { directionLines } from "./request-direction-review.mjs";
import { briefInfluence } from "./reply-influence-text.mjs";
import { stateInputLines } from "./state-inputs.mjs";
import { dispatchLines } from "./ownership-dispatch.mjs";
import { hash,same,wireKey } from "./load.mjs";

const short = (s,n=126) => {
  const t = String(s).replace(/\s+/g," ").trim();
  return t.length <= n ? t : t.slice(0,n-1)+"…";
};
const value = x => x === undefined ? "absent" : short(JSON.stringify(x),35);
function when(ms) {
  if (ms>0 && Number.isSafeInteger(ms))
    for (const [unit,scale] of [["d",86400000],["h",3600000],["s",1000]])
      if (ms%scale===0) return ms/scale+unit;
  return ms+"ms";
}
const last = xs => xs?.at(-1);
const first = (xs,n=3) => xs.slice(0,n).join(", ")+(xs.length>n?" and "+(xs.length-n)+" more":"");
const path = p => Array.isArray(p) ? p.join(".") : p;
const field = p => String(path(p)).replace(/^views\./,"").replace(/^result\./,"");
function difference(d,detail=false) {
  if (d.readFailure) {
    const name = field(d.path), a = d.before.failed, b = d.after.failed;
    if (!a) return name+" returned a value before. The candidate read failed with "+b+".";
    if (!b) return name+" failed with "+a+" before. The candidate returned a value.";
    return name+" failed in both versions. "+(a===b ? a+" gave different messages." : a+" changed to "+b+".");
  }
  if (/^timers\[\d+\]\.due(?:AtMs)?$/.test(d.path) && [d.before,d.after].every(Number.isSafeInteger))
    return field(d.path)+" changed from "+when(d.before)+" to "+when(d.after)+".";
  const key=detail && d.operation && /^pending\[\d+\]\.payload\.(.+)$/.exec(d.path)?.[1];
  if (key) {
    const line="Pending "+d.operation+" · "+key+" changed from "+JSON.stringify(d.before)+" to "+JSON.stringify(d.after)+".";
    if (short(line)===line) return line;
  }
  const a = value(d.before), b = value(d.after);
  return (d.operation ? d.operation+" " : "")+field(d.path)+
    (a===b ? " differs. See the full values in the report." : " changed from "+a+" to "+b+".");
}

const callerEvent = event => event?.kind && !event.kind.includes("::") &&
  event.attemptId==null && event.timerId==null && event.claimGen==null;

// The absent deferred flag alone cannot distinguish handling from
// ignoring. Use only the action recorded on both runs of this decision.
function pairedAction(d,detail=false) {
  const {caller:c, before, after, operation} = d;
  const event=last(d.trace)?.event;
  if (d.path==="deferred" && callerEvent(event) && c?.event===event.kind && (before===true)!==(after===true)) {
    const matches=(side,flag)=>side?.state && (side.action==="deferred" ? flag===true :
      ["handled","ignored"].includes(side.action) && same(flag,{absent:true}));
    if (!matches(c.before,before) || !matches(c.after,after)) return;
    const line=c.before.state===c.after.state ?
      "In "+c.before.state+", the previous version "+c.before.action+" "+c.event+". The new version "+c.after.action+" it." :
      c.event+" · previously "+c.before.action+" in "+c.before.state+", now "+c.after.action+" in "+c.after.state+".";
    if (short(line)===line) return line;
  }
  if (/^pending\[\d+\]$/.test(d.path) && operation) {
    const added=same(before,{absent:true}), request=added ? after : before;
    if ((added || same(after,{absent:true})) && request?.kind===operation && Number.isSafeInteger(request.attemptId)) {
      const line="Only the "+(added?"new":"previous")+" version had "+operation+" #"+request.attemptId+" pending";
      if (detail && request.payload!==undefined) {
        const full=line+" with "+JSON.stringify(request.payload)+".";
        if (short(full)===full) return full;
      }
      if (short(line+".")===line+".") return line+".";
    }
  }
}

// Caller data is useful when the same event occurs more than once.
// Either show the complete short sequence or keep the names alone.
function callerReplay(trace,title="Replay") {
  if (!trace?.[0]?.init || trace.length>5 || !Number.isSafeInteger(last(trace).atMs)) return;
  const steps=["start"];
  for (const {event} of trace.slice(1)) {
    if (!event?.kind) return;
    const data=callerEvent(event) && event.payload!==undefined ? JSON.stringify(event.payload) : "";
    if (short(data,35)!==data) return;
    steps.push(event.kind+(data?" "+data:""));
  }
  const line=title+" · "+steps.join(" → ")+" at "+when(last(trace).atMs);
  if (short(line)===line) return line;
}

function anotherReplay(d,repeat) {
  if (repeat?.kind!=="decision" || repeat.replayed!==true || repeat.path!==d.path ||
      repeat.operation!==d.operation || !same(d.caller,repeat.caller) || !repeat.trace?.length) return [];
  const action=pairedAction(repeat);
  if (!action || !pairedAction(d)) return [];
  if (d.caller) {
    if (!same(d.trace.slice(0,-1),repeat.trace.slice(0,-1))) return [];
    const line=callerReplay(repeat.trace,"Same handling on replay");
    return line ? [line] : [];
  }
  const [start,input,answer,again]=repeat.trace;
  if (d.trace?.length!==2 || repeat.trace.length!==4 || !same(start,d.trace[0]) || !same(input,again) ||
      !callerEvent(input?.event) || input.event.kind!==d.trace[1]?.event?.kind || repeat.before.absent!==d.before.absent ||
      answer?.event?.claimGen!==1 || !answer.event.attemptId || !answer.event.kind?.startsWith(d.operation+"::")) return [];
  const line=callerReplay(repeat.trace,"Another replay");
  return line ? [line,action] : [];
}

function comparison(r,e,add,remaining) {
  const d = e.migrationHistory?.change ?? e.upgrade?.change ?? e.sourceReplay?.change ??
    e.proof?.change ?? e.search?.change ?? e.boundReplay?.trials?.find(t=>t.change)?.change;
  const counts = r.status==="changed" && limitReplay(e,when);
  const summary = r.status==="changed" && cutoffSummary(e,when);
  const timed = summary && summary.lines.length<=remaining() ? summary : undefined;
  const paired=pairedDecision(r,d,short,when);
  // An opaque queue index sometimes repeats the exact field and values
  // from a checked earlier rule. Prefer the named operation and replay.
  const prior=priorRequestLines(e,value,true);
  const named=prior.length===1 && short(prior[0])===prior[0] &&
    earlierRows(e).find(r=>r.status==="refused")?.example?.baseline?.change;
  const repeated=named && d && d===e.proof?.change && !d.publicChange && !d.trace && !d.inputs &&
    /^pending\[\d+\]\.payload\./.test(d.path) && d.path.slice(d.path.indexOf(".payload.")+9)===named.path &&
    same(d.before,named.before) && same(d.after,named.after);
  if (d && !repeated && d!==counts?.explained && d!==timed?.explained) {
    const old = d===e.migrationHistory?.change || d===e.upgrade?.change;
    const events = d.inputs ?? d.trace ?? d.suffix;
    const answer = reply => reply.tag + (reply.value===undefined ? "" : "("+value(reply.value)+")");
    const steps = events?.map(x => old && x.replies?.length ? x.replies.map(answer).join(" + ") :
      x.event?.kind ?? (x.init ? "start" : x.claimAtMs!=null ? "dispatch" : "pump"));
    const path=paired?.path;
    // Leave the accompanying command and the two reply controls intact.
    const reserved=Number(!!d.publicChange)+(e.pairedAnswer?2:0);
    const detailed=path && 1+path.length+reserved<=remaining();
    const change=(paired && pairedAction(d,detailed)) || difference(d,detailed);
    add((old?"On reopening saved work, ":"")+(d.publicChange ? difference(d.publicChange) : change));
    if (old && last(d.prefix)?.partial) {
      const { settled, reply, outstanding } = last(d.prefix).partial;
      add("Before upgrade, "+settled.kind+" returned "+answer(reply)+" while "+outstanding.kind+" was outstanding.");
    }
    if (detailed) {
      path.forEach(add);
      if (paired.request && remaining()>reserved) add(paired.request);
    }
    else if (steps?.length) add((paired && callerReplay(d.trace)) || "Replay · "+(steps.length>5 ? "… → " : "")+steps.slice(-5).join(" → ")+
      (last(events).atMs!=null ? " at "+when(last(events).atMs) : ""));
    if (d.publicChange) add(change);
    const answers=pairedAnswerLines(r,d,!!detailed);
    if (answers.length<=remaining() && answers.every(s=>short(s)===s)) answers.forEach(add);
    if (d.event && d.rolledBack) {
      add(d.event.kind+" · both transactions rolled back. The caller got different errors.");
      add("Before · "+d.before.message);
      add("After · "+d.after.message);
    }
  }
  if (timed && timed.lines.length<=remaining()) timed.lines.forEach(add);
  if (counts) counts.lines.forEach(add);
  if (r.status==="changed" && e.currentInduction?.status==="proved" && e.previousInduction?.status==="proved") {
    const changed = r.changes?.filter(c=>c.kind==="request-limit").map(shortLimitChange).find(Boolean);
    if (changed) add(changed);
  }
  for (const line of prior) add(line);
  for (const line of priorReplyLines(e,true)) add(line);
  const guard = e.guardHistories?.witnesses?.[0], saved = e.validatorHistories?.witnesses?.[0];
  if (guard) {
    const item = guard.operation+" #"+guard.command.attemptId;
    add(guard.phase==="reopen" ? "The new code rejects saved "+item+" on startup." :
      "The new code rejected "+guard.event.kind+" and left "+item+" "+guard.after.status+".");
    if (guard.before.caller?.resumed && !guard.after.caller.resumed) {
      add("With that reply the caller reached "+guard.before.caller.state+" before the edit. Now it stays in "+guard.after.caller.state+".");
    } else if (guard.before.queued?.length && !guard.after.queued.length) {
      add("Only the previous program queued "+guard.before.queued[0].operation+".");
    }
  }
  if (saved) add("The new code rejects "+(saved.path ?? saved.event)+" = "+value(saved.value)+" from "+saved.state+".");
  if (e.guardAdmission?.status==="loss" && !guard) {
    const loss = e.guardAdmission.checks.find(x=>x.status==="loss");
    if (loss) add("A "+loss.operation+" rule rejects a previously allowed value. The old program might never issue it.");
  }
  const extra=paired && e.search.repeat && e.search.repeatDigest===hash(JSON.stringify([d,e.search.repeat])) &&
    anotherReplay(d,e.search.repeat);
  if (extra && extra.length<=remaining()) extra.forEach(add);
  if (r.status==="preserved") {
    add("Proved equal decisions, public views and executable guards on fresh starts.");
    if (e.proof.equalBounds?.length) add("The integer ranges agree. Rejected inputs can show different predicate text.");
    add(e.proof.migration?.status==="proved" ? "Proved the checked migration of saved values." :
      "Fresh starts leave older checkpoints and external services outside the proof.");
  } else if (!d && !timed && !guard && !saved && r.status!=="incompatible") {
    const c = r.changes?.find(c=>c.basis==="declaration") ?? r.changes?.[0];
    if (c) add((c.basis ?? "source")+" · "+c.subject+" "+c.text);
    if (e.proof?.error) add(e.proof.error);
    else if (e.proof?.status==="unverified") add("Equal decisions on fresh starts remain unproved.");
  }
}

function reply({row,field:f,matches,witness},e) {
  const to = row.event+" → "+row.to+" (line "+row.lines[0]+")";
  if (!f) {
    const names=matches.map(m=>m.request===m.answer || m.request.endsWith("."+m.answer) ?
      m.request : m.request+" → "+(m.answer || "reply value"));
    // Never hide a check behind "one more" if the full list fits.
    for (let n=names.length;n>0;n--) {
      const line=to+" requires matching "+first(names,n)+".";
      if (short(line)===line) return line;
    }
    return to+" checks "+names.length+" matching fields. See full report.";
  }
  const read = (x,key) => key ? key.split(".").reduce((a,k)=>a[k],x) : x;
  const rule=echoForAnswer(e,row,f);
  const explanation=to+" · "+rule;
  if (rule && short(explanation)===explanation) return explanation;
  const asked = value(read(witness.call.payload,f.request));
  const received = value(read(witness.answer,f.answer));
  const sameField = f.answer===f.request;
  const sent = to+" · sent "+f.request+" "+asked;
  return asked===received ? to+" · the values for "+f.request+" differed." :
    sent+", got "+(sameField?"":(f.answer||"reply")+" ")+received+".";
}

function timerChange(e,add) {
  for (const group of [e.currentRenewals,e.currentTimerPaths]) {
    if (group?.status!=="analyzed") continue;
    const t = group.timers.find(x=>x.sample);
    if (!t) continue;
    const s = t.sample, moved = s.replacement ?? last(s.moves);
    const via = s.event?.kind ?? first(s.steps.map(x=>x.event),2);
    const cause = s.moves?.length>1 ? "Repeating "+via : via;
    add(cause+" moved "+t.event+" from "+when(s.start.dueAtMs)+" to "+when(moved.dueAtMs)+".");
    if (t.status==="renewable" && t.repeat?.periodMs && s.noCaller) {
      add("Repeat this "+via+" alone every "+when(t.repeat.periodMs)+" and "+t.event+
        " can keep moving while commits, clocks and IDs permit.");
      if (s.atOriginal.state!==s.noCaller.state)
        add("At "+when(s.start.dueAtMs)+" · "+s.atOriginal.state+" with these calls, "+s.noCaller.state+" without them.");
    } else if (t.repeat?.second) {
      add("If these replies repeat in time, "+t.event+" can keep moving. A second round postponed it to "+when(t.repeat.second.replacement.dueAtMs)+".");
    } else if (s.cancelled?.length) {
      const c = s.cancelled[0];
      add("The same run retired "+c.kind+(c.handedOff?" after handoff":"")+". At the original time the state was "+s.atOriginal.state+".");
    } else if (Number.isSafeInteger(s.cutoffMs) && s.noCaller) {
      const cutoff = t.cutoff.field;
      const fixed = cutoff.startsWith("start.") || s.moves.every(m=>
        cutoff.split(".").slice(1).reduce((v,k)=>v?.[wireKey(k)],m.state.value)===s.cutoffMs);
      const at = fixed ? "The cutoff stayed at " : "The initial cutoff was ";
      add(at+when(s.cutoffMs)+". At the original time the state was "+s.atOriginal.state+" instead of "+s.noCaller.state+".");
    }
    break;
  }
}

function cutoff(e,add) {
  if (e.currentCutoffs?.status!=="analyzed") return;
  const rows = e.currentCutoffs.sends;
  const issued = s => s.relations.find(k=>k.left==="now" && k.right==="safe_until");
  const event = s => s.event ?? "start";
  const origins = issueOriginLines(e.currentCutoffs,true);
  for (const {line} of origins) add(line);
  for (const s of rows) {
    if (origins.some(o=>o.state===s.state && o.operation===s.operation)) continue;
    const drift = s.relations.find(k=>k.left==="safe_until" && (k.examples?.after || k.examples?.before));
    if (!drift) continue;
    const d = drift.examples.after ?? drift.examples.before;
    const separate = e.requestDates?.rows?.some(r => r.operation===s.operation && r.samples.length);
    const line = (separate ? "Separate SQLite example · " : "SQLite example · ")+event(s)+" queued "+s.operation+
      " at "+when(d.atMs)+", cutoff "+when(d.leftMs)+", "+drift.right+" "+when(d.rightMs)+".";
    if (short(line)===line) add(line);
    break;
  }
  for (const s of rows) {
    const examples = issued(s)?.examples;
    const d = examples?.at ?? examples?.after;
    if (!d) continue;
    const position = d.atMs===d.safeUntilMs ? "at" : "after";
    const expired = d.pump?.status==="expired" ? " Immediate dispatch returned Expired." : "";
    add(event(s)+" queued "+s.operation+" "+position+" its cutoff."+expired);
    const earlier = rows.find(t=>{
      const f = issued(t);
      return t.operation===s.operation && event(s)!==event(t) && t.state===s.state &&
        f?.status==="proved" && same(f.possible,["before"]);
    });
    if (earlier) add("For "+event(earlier)+" in "+s.state+", the same operation can only queue before its cutoff.");
    break;
  }
  for (const {bounds} of origins) bounds.forEach(add);
}

function terminal(e,add,stop) {
  const w = e.writeOutcomes;
  if (w?.status!=="sampled") return;
  const a = w.callers[0], b = w.answers[0];
  const shown = end=>{
    const views=Object.entries(end.views??{});
    if (views.length!==1) return end.tag;
    const [[name,result]]=views;
    return name+" "+value(result);
  };
  if (a && !(stop && a.write.kind===stop.write.kind && same(a.ending,stop.ending) &&
      same(a.recorded.inputs,stop.recorded.inputs))) {
    const events = a.recorded.inputs.map(i=>i.event.kind).join(" → ");
    add("After handoff · "+events+" ended in "+shown(a.ending)+" with either zero or one "+a.write.kind+" record.");
  }
  if (b) {
    const first = t=>t.inputs[0].event.kind;
    add("Simulated · "+first(b.noRecord)+" (0 records) and "+first(b.recorded)+" (1 record) → "+shown(b.ending)+".");
  }
}

function timedCycle(e,add) {
  const cycle = e.recurrence;
  if (cycle?.timed && cycle.status==="replayed") {
    const word = cycle.trace.slice(cycle.start+1,cycle.start+cycle.period+1).map(t=>t.event);
    add("Twice in SQLite · "+first(word)+" over "+when(cycle.periodMs)+" per turn.");
    if (cycle.timedIteration.status==="proved")
      add("This can keep repeating if those replies arrive immediately, timers fire when due and no one intervenes.");
  }
}

function lossFields(e,add) {
  if (e.afterLoss?.status!=="analyzed") return;
  const leaf = path=>last(path.split("."));
  for (const row of e.afterLoss.rows) {
    if (row.kind!=="read") continue;
    for (const f of row.fields) {
      // Similar names only help us choose what to show. The equality
      // comes from source checking and is conditional on both requests.
      if (!f.equal.length || f.equal.some(m=>leaf(m.from)===leaf(f.name))) continue;
      const peer = row.original.find(x=>x.type===f.type && leaf(x.name)===leaf(f.name));
      if (!peer) continue;
      const other = e.afterLoss.rows.find(q=>q.write===row.write && q.operation===row.operation &&
        q.kind==="read" && q.direct!==row.direct);
      const match = other?.fields.find(q=>q.name===f.name)?.equal.find(m=>m.from===peer.name);
      const show = (direct,from,note="")=>add((direct?"At loss":"Later after loss")+", if queued, "+
        row.operation+"."+f.name+" equals "+row.write+"."+from+"."+note);
      if (match && !row.direct) show(true,match.from);
      show(row.direct,f.equal[0].from," Check "+peer.name+" too.");
      if (match && row.direct) show(false,match.from);
      return;
    }
  }
}

function unused(e,add) {
  const r = e.current.requestSources?.replyData?.unusedFields?.[0];
  if (!r) return;
  const rules = e.currentExecutions.separateReplyRules?.some(x=>x.target===r.reply);
  const read = r.read.length ? "read ["+first(r.read)+"] and " : "";
  const end=rules?" Separate reply rules apply.":"";
  const prefix=r.reply+" · decisions and views ";
  const skipped="skip ["+first(r.unused,4)+"].";
  for (const line of [prefix+read+skipped+end,prefix+skipped+end,
    prefix+"skip "+r.unused.length+(r.unused.length===1?" field.":" fields.")+end]) {
    if (short(line)===line) return add(line);
  }
}

function highlightedOrder(e) {
  const orders = e.orders?.differences?.filter(x=>x.replayed && x.change) ?? [];
  return orders.find(x=>x.kind==="reply-reply") ?? orders[0];
}

function ordering(e,add,remaining) {
  const order = highlightedOrder(e);
  if (!order) return;
  const names = order.before.map(x=>x.event.kind);
  const head = when(order.atMs)+" · ";
  if (order.kind==="timer-caller" && order.change.path==="result" && order.outcomes?.length===2 &&
      order.outcomes[0].done!==order.outcomes[1].done) {
    const choices = [order.before,order.after].map((steps,i)=>{
      const lastStep = steps.flatMap(s=>s.committed??[]).at(-1);
      if (!lastStep) return;
      const ending = order.outcomes[i].done ? "finished in " : "still in ";
      return steps[0].event.kind+" first → "+ending+lastStep.state;
    });
    const msg = head+choices.join(". ")+".";
    if (choices.every(Boolean) && short(msg)===msg) return add(msg);
  }
  const what = difference(order.change);
  const who = names.join(" / ");
  if (head.length+who.length+what.length>112) {
    if (remaining()<2) return;
    add(head+"Swap "+who+".");
    add(what);
  } else add(head+"Reversing "+who+" · "+what);
}

function fieldLines(e) {
  const source=e.ownership?.fieldSource;
  const w = source?.status==="replayed" && source.witness;
  if (!w) return [];
  const linked = dispatchLines(source);
  if (linked.length && linked.every(line=>short(line)===line)) return linked;
  const both=shortHandle(e.handleContrast,e.currentInduction?.digest,w);
  if (both && short(both)===both) return [both];
  const read = w.reads.find(r=>r.different), slot = path=>[w.state,...path.slice(1)].join(".");
  return [w.command.kind+" #"+w.command.attemptId+" used "+slot(read.slot)+"."+read.field+
    ". Its reply closed the handle from "+slot(w.slots[0])+"."+
    (same(read.handle,w.handle) ? " All fields matched." : "")];
}

function notable(e,r,add,remaining,callerLines,detail=add,stop,followed,shownReceipt) {
  for (const line of decisionLines(e.currentExecutions,true)) add(line);
  for (const line of callerWaitLines(e.currentExecutions.liveWork)) add(line);
  const lost=lostRequestLine(e,e.currentInduction?.digest);
  if (lost) add(lost);
  for (const line of ambiguityLines(e.currentExecutions,value)) add(line);
  for (const line of receiptActionLines(e)) add(line);
  if (!shownReceipt) for (const r of [e.receiptPaths,e.reopenedReceipts]) if (r?.status==="sampled") {
    const s = r.samples.find(x=>x.difference);
    if (s) {
      const {before,after,path:p} = s.difference;
      const via = r===e.reopenedReceipts ? "after reopening" : "after lookup";
      add("Same receipt · "+field(p)+" was "+value(before)+" directly and "+value(after)+" "+via+".");
      if (s.direct.ending.tag!==s.recovered.ending.tag) {
        const f = s.suggested?.field;
        add((f ? "With "+(f.path.join(".")||"the reply")+" = "+value(f.after)+" · " : "")+
          s.direct.ending.tag+" directly, "+s.recovered.ending.tag+" "+via+".");
      }
      if (s.control) add("Changing only "+(s.control.field.path.join(".")||"the reply")+" changed only the "+s.control.changed+" answer.");
      break;
    }
  }
  const mismatch = r.lossLookups?.flatMap(l=>l.links.filter(x=>x.example?.equal===false).map(x=>({l,x})))[0];
  if (mismatch) {
    const {l,x} = mismatch;
    add("After a lost reply, "+l.write+" used "+x.from+" "+value(x.example.sent)+". "+l.read+" used "+x.to+" "+value(x.example.asked)+".");
  }
  for (const line of ticketLookupLines(e.ticketLookups)) add(line);
  for (const line of eligibleLines(e.currentCutoffs,e.currentInduction,true)) add(line);
  for (const line of shortDispatchWindows(e.currentCutoffs)) add(line);
  for (const line of elapsedLines(e.currentCutoffs,e.currentInduction,true)) add(line);
  // Keep the observed send count beside its cutoff. Redelivery examples
  // for a different operation must not displace a counter that stayed at one.
  if (e.afterRead?.status==="sampled")
    for (const line of retryCountLines(e.afterRead.retryCounts,true)) add(line);
  for (const line of tokenWriteLines(e,{brief:true,omitDirect:true,changesOnly:true})) add(line);
  const w = e.releaseWitnesses?.witnesses?.[0];
  if (w) add(w.reply+" sent "+value(w.issued)+". At the close on line "+w.closeLine+" the value was "+value(w.closed)+".");
  const late = e.ownership?.status === "sampled" && e.ownership.sites.find(s => s.sample?.introduced);
  const choice = e.ownership?.choice;
  const paired = choice?.status === "replayed" && choice.witness;
  if (paired) add(choice.message);
  const source = e.ownership?.fieldSource;
  const different = source?.status === "replayed" && source.witness;
  if (different) fieldLines(e).forEach(add);
  if (late) {
    const verb = late.sample.introduced.received ? "received" : "built";
    add(late.reply+" #"+late.sample.command.attemptId+" closed a "+late.resource+" "+verb+" after the request was queued."+
      (late.guarded ? " The declared key matched." : ""));
  } else if (!paired && !different && e.ownership?.status==="sampled" &&
      e.ownership.sites.every(s=>s.continuity.status==="carried" && s.sample)) {
    add("On fresh starts, each closed handle was already held when its request was queued. SQLite exercised every close site.");
  }
  for (const line of emptyShort(e.emptySlots)) add(line);
  // A witnessed call at a carried date needs both the cutoff equation
  // and the example. Keep them together before ordinary field summaries.
  const dates = e.requestDates?.program?.digest === e.currentInduction?.digest
    ? shortRequestDates(e.requestDates) : [];
  if (dates.length===2 && remaining()>=2) dates.forEach(add);
  for (const line of choiceShort(e.choices)) add(line);
  for (const line of recordShort(e.requestRecords)) add(line);
  for (const line of requestValueLines(e,{includeCondition:true})) {
    if (short(line)!==line) break;
    add(line);
  }
  for (const line of shortEqualArguments(e.currentInduction)) if (short(line)===line) add(line);
  for (const line of updateShort(e.numericUpdates)) add(line);
  for (const line of repeatLines(e.repeatEntry)) add(line);
  for (const line of retryLines(e.retryHandoffs,e.afterRead).slice(0,2)) add(line);
  for (const line of afterReadShort(e.afterRead)) add(line);
  for (const line of scaleShort(e.scaling)) add(line);
  for (const line of textChoiceShort(e.textChoices)) add(line);
  const exact=e.rounding?.digest===e.currentInduction?.digest && roundShort(e.rounding).length===2 &&
    e.rounding?.rows.find(row=>row.status==="proved");
  if (r.status==="analyzed" && !e.currentExecutions?.program?.ignoredEnforcements) {
    // Keep the first lookup and its later key together. A new offer
    // rule must not displace either half of a recurring worker path
    // or the limits proved for the actual outgoing request.
    const amounts=quantityLines(e,e.currentInduction?.digest,true);
    if (amounts.length) {
      const later=[];
      lossFields(e,s=>later.push(s));
      timedCycle(e,s=>later.push(s));
      if (later.length) {
        later.forEach(add);
        for (const line of shortRequestLimits(e.currentInduction,exact)) detail(line);
      }
    }
    const replyChange=shortReplyContrast(e.replyContrasts,e.currentInduction?.digest,e.remoteRules);
    if (replyChange && short(replyChange)===replyChange) detail(replyChange);
    const dispatch=shortClaimExample(e.claimContrast,e.currentInduction?.digest);
    if (dispatch && short(dispatch)===dispatch) detail(dispatch);
    if (amounts.length<=remaining() && amounts.every(line=>short(line)===line)) amounts.forEach(add);
    for (const rule of matchRuleLines(e.matchContrast,e.currentInduction?.digest,true))
      if (remaining()>0 && short(rule)===rule) detail(rule);
  }
  for (const line of shortRequestLimits(e.currentInduction,exact)) detail(line);
  for (const line of shortReplyWindows(e.replyWindows,highlightedOrder(e))) add(line);
  for (const line of dates) add(line);
  const answer = answerExamples(e.currentAnswers)[0];
  // The pair already shows this exact mismatch and its consequence.
  const covered=followed && answer?.field && answer.row.state===followed.state &&
    answer.row.event===followed.event && answer.row.to===followed.to && answer.row.lines.includes(followed.line) &&
    answer.field.answer===followed.field && answer.field.request===followed.field;
  // A different, unrelated mismatch on this same exit makes a poor
  // explanation for the controlled comparison. It remains in full review.
  const sameExit=shownReceipt && answer?.field && [shownReceipt.direct,shownReceipt.recovered].includes(answer.row.event) &&
    answer.row.to===shownReceipt.target;
  if (answer?.rank<=1 && !covered && !sameExit) add(reply(answer,e));
  terminal(e,add,stop);
  lossFields(e,add);
  unused(e,add);
  timerChange(e,add);
  const restarts = restartLines(e.currentExecutions,true);
  if (restarts.length<=remaining() && restarts.every(s=>short(s)===s)) restarts.forEach(add);
  ordering(e,add,remaining);
  cutoff(e,add);
  const fixed = e.currentRenewals?.status==="analyzed" &&
    e.currentRenewals.timers.find(t=>t.status==="fixed" && t.keptBy?.length);
  if (fixed && remaining()>0) {
    const msg = "In "+fixed.state+", "+fixed.keptBy[0].event+
      " leaves an active "+fixed.event+" due at the same time ("+when(fixed.delayMs)+" after entry).";
    if (short(msg)===msg) add(msg);
  }
  timedCycle(e,add);
  const watch = e.timeoutLoops?.rows?.find(x=>x.status==="proved");
  if (watch && e.timeoutLoops.status==="analyzed") {
    const [a,b] = watch.sample.boundaries;
    detail("If only timeouts keep arriving and commits succeed, "+watch.operation+" can repeat every "+when(b.atMs-a.atMs)+" in "+watch.from+".");
  }
  if (answer?.rank===2) detail(reply(answer,e));
  for (const line of carryLines(e.displayCarry,e.currentExecutions.program?.digest,true)) if (short(line)===line) add(line);
  const early=earlyInputLines(e.earlyInputs,e.currentExecutions.program?.digest);
  for (const line of callerLines.length && early.length ? callerLines : early) add(line);
  for (const line of displayLines(e.displayFields,e.currentExecutions.program?.digest,true)) if (short(line)===line) add(line);
  for (const line of answeredDisplays(e).slice(0,2)) if (remaining()>0 && short(line)===line) add(line);
  // Keep concrete loss and recurrence evidence. A multi-line decision
  // table can use the space left over only when the whole table fits.
  for (const line of replyRegionLines(e.replyRegions,e.currentExecutions.program?.digest,remaining())) add(line);
}

function recovery(e,r,add) {
  const h = e.recovery;
  if (h?.status!=="sampled") return;
  add("Restart tests · "+h.crashes+" process kills, "+h.redeliveries+" duplicate or stale deliveries ignored.");
  const a = e.batchRecovery;
  if (a?.writeGap) add("One caller got a simulated reply without its record in an earlier Writer write.");
  else if (a?.status==="sampled") add("Both callers matched the uninterrupted run through "+a.cases.length+" extra process kills.");
  const lookups = new Set(r.lossLookups?.map(x=>x.write));
  const repeat = h.programRepeats.find(x=>lookups.has(x.operation)) ?? h.programRepeats[0];
  if (repeat) {
    const row = h.cases[repeat.caseIndex].recovery.outcomes[repeat.outcomeIndex];
    const counts = row.writes.find(w=>w.kind===repeat.operation && same(w.payload,row.trace[repeat.stepIndex].payload));
    add("The program repeated "+repeat.operation+". Simulated recipient records · "+counts.ordinary+" normally, "+counts.idempotent+" with exact deduplication.");
  } else {
    const copy = h.cases.find(c=>c.cut==="after-write")?.recovery.transportCopy;
    if (copy) add("Delivering "+copy.kind+" twice gave "+copy.ordinary+" records, "+copy.idempotent+" with exact deduplication.");
  }
}

function facts(e,r,add) {
  const f = e.currentInduction, x = e.currentExecutions;
  if (f?.status!=="proved" || x?.status!=="sampled") return;
  const related = new Set(r.lossLookups?.map(l=>l.write));
  const writes = f.requests.filter(b=>b.kind==="write" && Number.isSafeInteger(b.upperBound))
    .sort((a,b)=>Number(related.has(b.operation))-Number(related.has(a.operation)) || b.upperBound-a.upperBound);
  const starts = shortWorkerCalls(r);
  if (starts && short(starts)===starts) add(starts);
  else if (writes.length) add("Proved queue limits per fresh instance · "+first(writes.slice(0,2).map(b=>b.operation+" ≤ "+b.upperBound))+".");
  const work = x.liveWork, stronger=workExclusionLines(e,true);
  const options=callerStrategyLines(e.callerStrategies,e.currentInduction?.digest,true);
  if (options.length && !callerWaitLines(work).length) add(options[0]);
  else if (stronger.length) add(stronger[0]);
  else if (work?.status==="proved" && work.rows.length && !callerWaitLines(work).length) {
    if (work.gaps.length) {
      const g = work.gaps[0];
      if (work.gaps.length===1 && g.callers?.length) add("A wait in "+g.tag+" can need caller input. Handlers include "+first(g.callers)+".");
      else add("If progress stops before completion, check "+first(work.gaps.map(g=>g.tag))+".");
    }
    else add("Every nonterminal step leaves work with a handler. Delivery and successful commits still matter.");
  }
  const lookup = r.lossLookups?.find(l=>l.links.some(x=>x.relation==="same-term"));
  if (lookup) {
    const x = lookup.links.find(q=>q.relation==="same-term");
    add(lookup.read+" uses the same expression for "+x.to+" as "+lookup.write+" uses for "+x.from+".");
  }
}

// The input that triggered a bad calculation or refinement check can be
// older than the last event.
// Keep the actual order, including repeated events. No individual field
// or source location is identified as the cause by this replay.
function expressionReplay(f,room) {
  const { trace } = f;
  if (!["ArithmeticError","RefinementError"].includes(f.name) || !f.replayed || !trace?.[0]?.init ||
      trace.length<2 || f.step!==trace.length-1) return;
  if (room<1) return [];
  if (trace.length===2 && !trace[0].atMs && !Object.keys(trace[0].init).length) return;
  if (trace.length<=4) {
    const steps = trace.map(({init,event,atMs})=>{
      const input = init ?? event.payload;
      const action = init ? "start" : event.timerId ? "timer "+event.kind :
        event.attemptId ? "reply #"+event.attemptId+" "+event.kind : event.kind;
      return when(atMs)+" "+action+(input===undefined ? "" : " "+JSON.stringify(input));
    });
    const one = "Replay · "+steps.join(" → ");
    if (short(one)===one) return [one];
    const rows = steps.map((s,i)=>"Replay "+(i+1)+"/"+steps.length+" · "+s);
    // Never silently cut off the failing step or change a quoted input.
    if (rows.length<=room && rows.every(s=>short(s)===s)) return rows;
  }
  const { atMs, event } = last(trace);
  if (event.payload!==undefined) {
    const end = "Last input at "+when(atMs)+" · "+JSON.stringify(event.payload)+" · earlier steps omitted.";
    if (short(end)===end) return [end];
  }
  return ["See the full review for the "+trace.length+" replay steps."];
}

export function issues(r,e,add,remaining,receipt=[],viewHint) {
  if (r.error || r.blocked) add(r.error ?? r.blocked);
  if (r.files.length===1) {
    for (const line of eventStopLines(e,true)) add(line);
    if (e.deadlock) {
      const options=callerStrategyLines(e.callerStrategies,e.currentInduction?.digest,true);
      for (const line of options.length?options:workExclusionLines(e,true)) add(line);
    }
    for (const line of alarmLines(e,true)) add(line);
    for (const line of blockedReplyLines(e.blockedReplies,e.currentInduction?.digest,true)) add(line);
  }
  if (r.files.length===1) for (const {state,event,refusal} of checkedJointRefusals(e.eventMultiple,e.currentInduction?.digest))
    add("SQLite · "+state+" + "+event+" rolled back at "+(refusal.rule.error==="RefinementError" ?
      "request "+(refusal.site+1)+" "+refusal.rule.operation+" ("+refusal.rule.name+")" :
      refusal.rule.name)+" L"+refusal.rule.line+".");
  if (e.writerCompletion?.status==="blocked" && e.startRules)
    for (const line of writerCompletionLines(e.writerCompletion,e.currentInduction?.digest,e.startRules)) add(line.trim());
  const specific=receipt.length && remaining()>=receipt.length && receipt.every(s=>short(s)===s);
  if (specific) receipt.forEach(add);
  if (viewHint && (!receipt.length || specific) && remaining()>=viewHint.length &&
      viewHint.every(s=>short(s)===s)) viewHint.forEach(add);
  if (r.files.length===1 && r.status==="analyzed" && remaining()>=2)
    for (const line of recordLines(e.recordMatches,e.currentInduction?.digest,true)) add(line);
  if (r.files.length===1 && r.status==="analyzed" && remaining()>=2) {
    const pair=requestComparisonLines(e,{brief:true});
    if (pair.length===2 && pair.every(s=>short(s)===s)) pair.forEach(add);
  }
  if (!specific && r.files.length===1 && r.status==="analyzed" && remaining()>=2) {
    // A fresh-run comparison may cover a later write missed by the direct reply.
    const all=tokenWriteLines(e,{brief:true,omitDirect:true,acrossOnly:true});
    const pairs=all.length>=2 ? all.slice(0,2) : tokenPairLines(e,{brief:true});
    if (pairs.length===2 && pairs.every(s=>short(s)===s)) pairs.forEach(add);
  }
  if (r.files.length===1 && r.status==="analyzed" && e.fixedAlarm?.status==="moved")
    for (const line of fixedAlarmLines(e.fixedAlarm,e.currentInduction?.digest))
      add(short(line)===line ? line : "SQLite saw a change to the original alarm or a saved date. See full review.");
  if (e.recovery && e.recovery.status!=="sampled") {
    const h=e.recovery;
    add("Recovery "+h.status+" · "+(h.message ?? h.error ?? "See recovery details."));
  }
  for (const line of guardLines(e.guardDomain,true)) add(line);
  if (r.files.length===1) for (const line of eventRefusals(e.eventRules,e.currentExecutions?.program?.digest,true))
    if (short(line)===line) add(line);
  if (e.guardDomain?.blockedStart && e.proof?.status==="proved" && e.proof.enforcement==="included")
    add("The two releases make equal fresh decisions. They share this startup failure.");
  for (const part of [e.compatibility,e.currentContract,e.current,e.previous]) {
    const d = part?.diagnostics?.[0];
    if (d) add([d.code,d.line ? "line "+d.line : "",d.message].filter(Boolean).join(" "));
  }
  const batch = e.writeBatches;
  if (batch?.attempts?.status==="idle") {
    add("TLC can reach "+batch.attempts.idle.tag+" with no pending requests before completion.");
    const x = batch.attempts.execution;
    if (x?.status==="replayed") {
      add("SQLite stopped at "+when(last(x.trace).atMs)+(x.samePath?" on the TLC path":" by a different path")+
        ". No active timer or caller input remains.");
      const events=x.trace.slice(1).map(s=>last(s.event.split("::"))+" #"+s.input.event.attemptId+" at "+when(s.atMs));
      add("SQLite replay · "+events.join(" → "));
      if (x.reboots.length) add("A new worker recovered the dispatched writes after SQLite reopened.");
      return;
    }
    add("No confirmed SQLite stop.");
  }
  if (batch?.pair) {
    const [,other] = batch.pair;
    const reply = other.answers[0], close = reply.closes[0];
    const views = Object.values(other.views);
    const ending = views.length===1 ? value(views[0]) : other.terminal.tag;
    const outcome = "Both runs reached "+ending+". In one, no ordinary reply committed for "+value(other.unanswered[0])+".";
    const detail = close ? "The reply for "+value(reply.body)+" closed "+value(close.handle)+" at line "+close.line+". " : "";
    const example = "One example launch. ", caution = "A cancelled write may already have taken effect.";
    if (short(example+outcome)===example+outcome && short(detail+caution)===detail+caution) {
      add(example+outcome);
      add(detail+caution);
    } else {
      add(outcome);
      if (detail) add(detail);
      add(example+caution);
    }
  }
  const stop = e.deadlock;
  if (stop?.status==="replayed") {
    const x = stop.final, event = last(stop.trace);
    add("Stuck in "+x.state+" after "+event.event+(event.ignored?" was ignored":"")+". No pending request, usable timer or handled input.");
  }
  for (const [name,label] of [["current","Candidate"],["previous","Previous"]]) {
    const prefix = r.files.length===2 ? label+" · " : "";
    for (const line of viewFailureLines(e[name+"Views"]).slice(0,-1)) add(prefix+line);
    const checked = e[name+"Expressions"]?.firstFailure;
    const hazard=e[name+"Evaluations"]?.rules?.rows?.find(r=>r.protocol && !r.atSource);
    if (hazard && !checked) {
      add(prefix+"Rule "+hazard.name+" at line "+hazard.line+" · "+hazard.protocol.message);
      add("A typed exchange can cause this. No workflow execution confirmed it.");
    }
    if (checked) {
      const at = checked.from ? checked.from+" on "+checked.event : "init";
      const input = last(checked.trace);
      const data = input?.init ?? input?.event?.payload;
      const error = checked.message.replace(/ \(where .*\): received /," · received ");
      add(prefix+"SQLite with guards · "+at+" · "+error);
      const replay = !prefix && expressionReplay(checked,remaining()-1);
      if (replay) replay.forEach(add);
      else if (data!==undefined) add("Input at "+when(input.atMs)+" · "+JSON.stringify(data));
      // Finding an input for one expression can expose an earlier error
      // in the same step. The line is only the origin of the search.
      add("Search started at line "+checked.target.line+" · "+checked.target.label+".");
    }
    const sampled = e[name+"Executions"], f = sampled?.firstFailure;
    if (allRefused(sampled)) {
      for (const line of refusalLines(sampled,value)) add(prefix+line);
      if (!checked && !e[name+"Views"]?.firstFailure) {
        const view=e[name+"Views"]?.safety?.checks?.find(x=>x.status==="proved" &&
          (x.proof?.replyEvents || x.proof?.requiresStartGuards));
        if (view) {
          const {target,proof}=view;
          const checks=[proof.requiresStartGuards?"launch":"",...(proof.replyEvents??[])].filter(Boolean);
          add(prefix+target.label+" at line "+target.line+" is safe on fresh writes with "+checks.join(" and ")+" checks enabled.");
        }
        const [detail]=guardedLines(e[name+"Expressions"]);
        if (detail) add(prefix+detail);
      }
      continue;
    }
    if (!f || !f.replayed || !f.view && checked && checked.message===f.message) continue;
    const view = e[name+"Views"]?.firstFailure;
    if (f.view && f.view===view?.view && f.error===view.name && f.message===view.message) continue;
    const event = last(f.trace)?.event?.kind??"init";
    const guard = sampled.program?.ignoredEnforcements ? " without executable guards" : "";
    const action = f.view ? "Replayed read of "+f.view : "Replayed decision";
    add(prefix+action+guard+" · "+event+" · "+f.message);
  }
  const c = e.currentContract;
  if (c && c.status!=="no-claims") {
    const bad = c.claims?.find(x=>x.status==="violated");
    if (bad) {
      add("Bounded model · "+bad.name+" at line "+bad.line+" was violated.");
      if (bad.execution?.summary) add(bad.execution.summary);
    } else if (c.status==="bounded") {
      const evaluation=e.currentEvaluations;
      if (evaluation?.status==="failed") add("The bounded model passed. The failing decision did not commit in SQLite.");
      else {
        add("Declared checks passed in the bounded model.");
        if (c.claims?.some(x=>x.name.startsWith("Live_")) && evaluation &&
            ["incomplete","unavailable"].includes(evaluation.status)) add(evaluation.summary);
      }
    }
    else add("Declared checks · "+c.status);
  }
  for (const x of [e.currentExecutions,e.previousExecutions,e.recoveryEquations,e.recoveryRequestLimits,
      e.currentAnswers?.recovery,e.batchRecovery,e.receiptPaths,e.reopenedReceipts,e.afterRead,e.retryHandoffs,e.afterLoss?.samples]) {
    if (!["unverified","failed","disagreement"].includes(x?.status)) continue;
    const message = x.error ?? x.message ?? x.disagreement?.error ?? x.disagreement?.reason ?? x.failure?.message;
    if (message) add(message);
  }
  // Retain both linked closes together, including when the ordered
  // graph now admits a program that once stopped at E0804.
  if (r.files.length===1 && batch && e.ownership?.status==="sampled") {
    const lines = fieldLines(e);
    if (!batch?.pair && lines.length>1) lines.push("A cancelled write may already have taken effect.");
    // When the pair already shows this close, leave room for a conclusion
    // across all retries. Preserve linked traces that add a later close.
    const repeated = batch?.pair && lines.length===1 && handleLines(batch.control).length;
    if (!repeated && lines.length<=remaining() && lines.every(line=>short(line)===line)) lines.forEach(add);
  }
  const control = batch?.control;
  if (r.files.length===1 && control?.status==="proved") {
    const [fact] = handleLines(control);
    if (fact && remaining()>0 && short(fact)===fact) add(fact);
    for (const line of requiredAnswers(control)) if (remaining()>0 && short(line)===line) add(line);
    const ordered = e.current?.automatic?.orderedWrites;
    if (ordered && e.currentExecutions?.ordered?.status==="matched" && remaining()>0) {
      add(ordered.allFairRunsTerminate ?
        "Queue model · Every run ends within "+e.current.automatic.requests[0].maxSends+" writes if each attempt gets a reply or is cancelled." :
        "Queue model · Even if every attempt gets a reply or is cancelled, writes can continue forever.");
    }
    if (remaining()>0) add("Every successful start queues "+control.initial.sends+" writes. At most "+control.maxPending+
      " are pending after any committed reply.");
    const a = batch.attempts;
    if (remaining()>0 && a?.status==="checked" && a.starvation) {
      const {tag,repeat} = a.starvation;
      add("Without fair service in "+tag+", "+repeat.reply+" can repeat on position "+(repeat.slot+1)+
        " while the oldest request waits.");
    }
  }
}

function finish(r,out,body,rest=0) {
  const heading=r.status.toUpperCase()+"  "+short(r.files.join(" → "),96);
  const where=out ? "Full evidence in "+short(out,70)+"/report.json" : "Omit --brief for details and assumptions.";
  const more=rest===1 ? "1 more highlight. " : rest>1 ? rest+" more highlights. " : "";
  return [heading,...[...body,more+where].map(line=>"  "+line)].join("\n");
}

function calculated(r,out,digest) {
  const body=calculationBrief(r,digest);
  if (!body.length) return;
  const e=r.evidence, witness=answerExamples(e.currentAnswers)[0];
  // A concrete mismatch supplements the complete rule explaining it.
  const [example]=recordAgreementLines(e,digest,{compact:true});
  if (example && short(example)===example) body.push(example);
  const alarm=fixedAlarmLines(e.fixedAlarm,digest)[0];
  if (alarm && short(alarm)===alarm) body.splice(1,0,alarm);
  if (witness?.rank<=1) {
    const line=reply(witness,e);
    if (short(line)===line) body.push(line);
  }
  const extra=[];
  recovery(e,r,s=>extra.push(s));
  if (extra.length>2 || !extra.every(s=>short(s)===s)) return;
  const dispatch=shortDispatch(r);
  if (dispatch) body.push(dispatch+" Abandoned write claim → UncertainCrash. No resend of that attempt.");
  if (body.length<11 && !extra.length) body.push(...finalReadLines(e,digest,true));
  body.push(...extra,
    "Committed steps, fresh SQLite, one owner. Providers may see duplicates. Examples use simulated services.");
  return finish(r,out,body);
}

export function brief(r,out) {
  const e = r.evidence, pair = r.files.length===2;
  let limit = 8;
  const tables = pair ? [] : tableLines(e.replyTables,e.currentExecutions?.program?.digest,true);
  const callerLines = !pair && r.status==="analyzed" && !e.currentExecutions?.program?.ignoredEnforcements ?
    callerActionLines(e.callerActions,e.currentExecutions?.program?.digest,true) : [];
  let eventLines = [], readLines = [], savedLines = [];
  const lines = [], add = s=>{ const x=short(s); if (!lines.includes(x)) lines.push(x); };
  const receipt=!pair && r.status==="analyzed"?receiptRequirementLines(e,out,true):[];
  const viewHint=!pair && r.status==="analyzed"?receiptViewHint(e,out):undefined;
  issues(r,e,add,()=>limit-lines.length,receipt,viewHint);
  const opening=pair?[]:blockedExitLines(e);
  if (opening.length) {
    const evidence=e.currentExpressions?.firstFailure?
      "SQLite confirmed the failure above. A separate proof covers all exit routes.":
      "SQLite confirmed a launch. Later examples use hypothetical inputs and saved values.";
    const summary=opening.map(line=>short(line));
    const details=lines.slice(0,limit-3);
    const ordered=e.currentExpressions?.firstFailure ? [...details,...summary] : [...summary,...details];
    return finish(r,out,[...ordered,evidence],Math.max(0,lines.length-limit+3));
  }
  const shownReceipt=receipt.length && receipt.every(s=>lines.includes(s)) && e.receiptAsymmetry.rows[0];
  if (!pair && r.status==="analyzed" && e.startRules?.claim?.assignment) {
    const row=checkedInitial(e,e.currentInduction?.digest);
    if (row?.queue && short(row.queue)===row.queue) add(row.queue);
  }
  if (!pair && r.status!=="invalid") for (const line of roundShort(e.rounding)) if (short(line)===line) add(line);
  if (!pair) for (const line of influenceLines(e.readInfluence,value,true)) if (short(line)===line) add(line);
  if (pair) comparison(r,e,add,()=>limit-lines.length);
  if (r.status!=="invalid" && e.currentExecutions?.status==="sampled") {
    const digest=e.currentExecutions.program?.digest;
    const canShow=!pair && r.status==="analyzed" && !e.currentExecutions.program?.ignoredEnforcements;
    if (canShow) for (const line of clockTies(e.clockContrast,digest))
      if (lines.length<limit && short(line)===line) add(line);
    const stop=canShow && shortStop(e.stopContrast,digest);
    const shown=stop && lines.length<limit && short(stop.line)===stop.line;
    if (shown) add(stop.line);
    if (canShow && !lines.length && e.fixedAlarm?.status==="proved") {
      const path=alarmChoiceBrief(r,digest);
      if (path.length) return finish(r,out,[...path,
        "Per fresh instance, one SQLite owner · ≤1 write call across restarts. Simulated services. Providers may see duplicates."]);
    }
    if (canShow && !lines.length) {
      const summary=allocationBrief(r,digest);
      if (summary.length) return finish(r,out,summary);
    }
    if (canShow && !lines.length && e.eventOpening) {
      const block=calculated(r,out,digest);
      if (block) return block;
    }
    if (canShow && !lines.length && !e.recovery && e.receiptInterventions) {
      const inserted=interventionHighlight(e,out);
      if (inserted.length && inserted.length<=limit && inserted.every(s=>short(s)===s))
        return finish(r,out,[...inserted,"Simulated replies and clocks. What the service stored remains unverified."]);
    }
    const revisions=canShow?correctionLines(e,out,true):[];
    if (lines.length+revisions.length<=limit && revisions.every(s=>short(s)===s)) {
      // Keep the input histories together. A fresh order or an
      // alternative receipt should never look like the next event.
      if (!lines.length && !e.recovery && revisions.length>=5 && revisions.at(-1).startsWith("SQLite · "))
        return finish(r,out,[...revisions,
          "Fresh runs, committed handlers. SQLite examples use simulated clocks and replies. Delivery is unverified."]);
      revisions.forEach(add);
    }
    const loss=canShow?shortBalanceContrast(e.balanceContrast,digest):[];
    if (lines.length+loss.length<=limit && loss.every(s=>short(s)===s)) loss.forEach(add);
    const balance=canShow?replyBalanceLines(e,true,out,limit-lines.length):[];
    if (lines.length+balance.length<=limit && balance.every(s=>short(s)===s)) balance.forEach(add);
    if (canShow) for (const line of replyTotalLines(e,true,out)) {
      if (lines.length>=limit || short(line)!==line) break;
      add(line);
    }
    if (canShow && e.offeredRecords) {
      const [change]=offeredRecordLines(e,digest,{changesOnly:true});
      if (change && short(change)===change) add(change);
    }
    if (canShow) for (const line of terminalAmountLines(e,out,true))
      if (lines.length<limit && short(line)===line) add(line);
    if (canShow && e.receiptOrigins) {
      const change=receiptOriginLines(e,digest,{changesOnly:true}).find(s=>short(s)===s);
      if (change) add(change);
    }
    const matched=canShow ? callerAmountLines(e,out,true) : [];
    if (lines.length+matched.length<=limit && matched.every(s=>short(s)===s)) matched.forEach(add);
    const difference=canShow ? recordAgreementLines(e,digest,{first:true}) : [];
    if (lines.length+difference.length<=limit && difference.every(s=>short(s)===s.trim()))
      difference.forEach(add);
    const messages=canShow ? messagePairLines(e.messagePairs,digest).slice(0,2) : [];
    if (lines.length+messages.length<=limit && messages.every(s=>short(s)===s)) messages.forEach(add);
    const choices=canShow ? callerChoices(e,digest) : [], later=[];
    const reads=canShow ? readGroups(e.callerActions,digest) : [];
    readLines=reads.flat();
    const block=reads.length && !tables.length && !choices.length ? readBlock(e,digest) : [];
    // These conditions cover all typed replies, including the subset
    // allowed by an executable guard. The samples themselves use guards.
    const deliveries=!pair && r.status==="analyzed" ? localHighlights(e.replyLocalReads,digest)
      .find(group=>group.every(s=>short(s)===s)) : undefined;
    // A two-line local example includes an actual stored change that
    // every public view hid. Reserve both lines before routine facts.
    // Keep any neighbouring reply table whole or leave it to the report.
    const hidden=deliveries?.length===2 && lines.length+deliveries.length<=limit;
    if (hidden) {
      if (lines.length+deliveries.length+tables.length>limit) tables.length=0;
      tables.unshift(...deliveries);
      tables.forEach(add);
    }
    if (!pair && r.status==="analyzed") for (const line of ticketExamples(e.replyLocalReads,digest,true))
      if (lines.length<limit && short(line)===line) add(line);
    const effect=canShow && briefInfluence(e,out);
    const show=effect && lines.length+effect.lines.length<=limit && effect.lines.every(s=>short(s)===s);
    if (show) effect.lines.forEach(add);
    if (canShow && lines.length<limit) for (const line of directionLines(e,out,true))
      if (short(line)===line) add(line);
    const firstChoice=lines.length;
    const detail=s=>{ later.push(short(s)); add(s); };
    if (!pair) notable(e,r,add,()=>limit-lines.length,callerLines,choices.length || block.length ? detail : add,shown && stop.row,show && effect.x && effect.r,shownReceipt);
    const beforeRestart=lines.length;
    recovery(e,r,add);
    // Asking for restart trials should not discard an entire sequence
    // that fits on its own. Charge at most two extra lines, and only
    // for actual restart findings with a complete caller sequence.
    const withRestart=limit+Math.min(2,lines.length-beforeRestart);
    if (!hidden && deliveries && lines.length+deliveries.length+tables.length<=withRestart) {
      limit=withRestart;
      tables.push(...deliveries);
    }
    tables.forEach(add);
    // Reserve space for concrete discrepancies and complete reply
    // tables. Present a whole decision group in execution order.
    const keep=lines.filter((s,i)=>i<firstChoice || !later.includes(s));
    if (choices.length && keep.length+choices.length<=withRestart) {
      limit=withRestart;
      eventLines=choices;
      lines.splice(firstChoice,lines.length-firstChoice,...choices,...keep.slice(firstChoice));
      const matches=matchLines(e.replyTables,digest);
      matches.forEach(add);
      tables.push(...matches);
      later.forEach(add);
    }
    const options=canShow ? optionLines(e.displayOptions,digest,true) : [];
    const start=canShow ? launchIntervalLines(e,true).slice(0,1) : [];
    if (block.length && new Set([...keep,...callerLines]).size+readLines.length+block.length<=withRestart) {
      limit=withRestart;
      // Keep concrete discrepancies, drop no timeout or answer, and
      // put a full sequence in the order in which a caller encounters it.
      const fixed=keep.filter(s=>!callerLines.includes(s));
      const spare=limit-fixed.length-callerLines.length-readLines.length-block.length;
      const decisions=[];
      eventLines=addEventRules(e,digest,decisions,spare);
      const first=spare>=decisions.length+options.length+start.length ? start : [];
      lines.splice(0,lines.length,...fixed,...first,...readLines,...block,...decisions,...callerLines);
      tables.push(...block);
      options.forEach(add);
      start.forEach(add);
      later.forEach(add);
    } else {
      if (canShow && !eventLines.length) eventLines=addEventRules(e,digest,lines,limit);
      for (const group of reads) if (lines.length+group.length<=limit) group.forEach(add);
      options.forEach(add);
      start.forEach(add);
    }
    // Preserve whole input and reply tables before adding an example
    // about swapping a pair of callers.
    const order=canShow && shortOrdering(e.orderingContrast,digest);
    if (order && lines.length<limit && short(order)===order) add(order);
    const retry=canShow && shortRetry(e.retryContrast,digest);
    if (retry && lines.length<limit && short(retry.line)===retry.line) add(retry.line);
    const interval=canShow && shortIntervalContrast(e.intervalContrast,digest);
    if (interval && short(interval)===interval) add(interval);
    const stage=canShow && shortStage(e.stageContrast,digest);
    if (stage && lines.length<limit && short(stage)===stage) add(stage);
    if (canShow) savedLines=[...assignmentSummary(e.replyAssignments,digest,true),
      ...variantSummary(e.replyVariants,digest,true)].filter(s=>short(s)===s);
    if (!pair && tables.length) launchLines(e,true,true).forEach(add);
    if (canShow && e.fixedAlarm?.status==="proved")
      for (const line of fixedAlarmLines(e.fixedAlarm,digest)) if (short(line)===line) add(line);
    if (!pair) facts(e,r,add);
    if (!pair && !tables.length) launchLines(e,true).forEach(add);
  }
  if (!pair && r.status==="analyzed" && lines.length<=limit-2) {
    const matches = stateInputLines(e.currentInduction,e.currentExecutions);
    if (matches.every(s=>short(s)===s)) matches.forEach(add);
  }
  if (lines.length<limit && e.currentExecutions?.status==="sampled") callerLines.forEach(add);
  // A saved equation may use free space, never displace a retry bound.
  if (lines.length<limit) savedLines.forEach(add);
  if (lines.length<limit && !pair && r.status==="analyzed" && !e.currentExecutions?.program?.ignoredEnforcements)
    finalReadLines(e,e.currentInduction?.digest,true).forEach(add);
  // Keep the scope beside the proof and leave existing warnings first.
  if (pair && lines.length<=limit-2) displayProofLines(e.displayProof).forEach(add);
  if (!lines.length) add(r.status==="analyzed" ? "Read the full inspection for coverage and open checks." :
    "Read the detailed report for the reason behind this verdict.");
  const body = lines.slice(0,limit);
  if (r.status==="preserved") {
    const scope = e.currentExecutions?.program?.ignoredEnforcements
      ? "Equal guards can still reject the same input." : "Equal programs can share a mistake.";
    body.push(scope+" External policies and outcome files need separate checks.");
  } else if (r.status!=="invalid" && e.current) {
    const omitted = e.currentExecutions?.program?.ignoredEnforcements;
    const replies = body.some(s=>tables.includes(s) || savedLines.includes(s));
    body.push(eventLines.length ?
      replies ? "Event rules and reply tables assume commits and successful reads. Queuing is local. Simulated clocks and services." :
      "Event rules assume commits. A queued write may never start. Examples use simulated clocks and services." :
      omitted && replies ?
      "Graph samples omit executable guards. Reply tables assume commits and successful reads. Clocks and services are simulated." :
      omitted ? "Graph samples omit executable guards. Examples use simulated clocks and services." :
      body.some(s=>callerLines.includes(s) || readLines.includes(s)) ?
      "Fresh runs. Caller and reply tables assume commits and successful reads. Writes are queued. Simulated clocks and services." :
      replies ?
      "Reply tables assume commits and successful reads. Examples use simulated clocks and services." :
      "Examples use simulated clocks and services. Check the results against your requirements.");
  }
  return finish(r,out,body,Math.max(0,lines.length-limit));
}
