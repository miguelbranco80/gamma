import {brief,issues} from "./brief.mjs";
import {bandLine} from "./result-bands.mjs";
import {disagreementLines,splitLines} from "./split-text.mjs";
import {workLines} from "./event-work-text.mjs";
import {inputEffectLines} from "./input-effect.mjs";
import {deferralRows} from "./caller-deferrals.mjs";
import {checkedActions} from "./caller-action-run.mjs";
import {checkedChoices} from "./choice-law.mjs";
import {append,branches,wrap} from "./decision-rows.mjs";
import {offeredRecordLines} from "./offered-record.mjs";
import {receiptOriginLines} from "./receipt-origin-text.mjs";
import {receiptCriterionLines} from "./receipt-criteria.mjs";
import {replyContrastLines} from "./reply-contrasts-text.mjs";
import {claimRuleLines} from "./claim-contrast.mjs";
import {matchRuleLines} from "./match-contrast.mjs";
import {quantityLines} from "./quantity-text.mjs";
import {contrastSections} from "./single-contrasts.mjs";
import {recordAgreementLines} from "./record-agreement.mjs";
import {replyRows} from "./decision-replies.mjs";
import {calculationGroups} from "./event-calculation-text.mjs";
import {checkedEvents} from "./event-coverage.mjs";
import {checkedMultiple} from "./event-multiple.mjs";
import {checkedRules} from "./event-replay.mjs";
import {duration} from "./event-rule-text.mjs";
import {answerText,checkedAnswers} from "./read-answers.mjs";
import {checkedStart} from "./start-replay.mjs";
import {startRuleLines} from "./start-rule-text.mjs";
import {workExclusionLines} from "./work-exclusion.mjs";
import {shortDispatch,shortWorkerCalls} from "./worker-calls.mjs";

function eventLabel(c) {
  if (!c.timer) return c.event;
  if (c.outside) return "deferred "+c.event;
  return c.event+" after "+duration(c.delayMs)+(c.deferredFrom?" or replayed":"");
}

export function decisionLines(report) {
  const e=report.evidence,d=e.currentInduction?.digest;
  if (report.status!=="analyzed" || report.files.length!==1 || !d || e.currentExecutions?.status!=="sampled" ||
      e.currentExecutions.program?.digest!==d ||
      e.currentInduction.status==="contradicted" || e.recovery) return [];
  const start=checkedStart(e.startRules,d)?.claim;
  const coverage=checkedEvents(e,d);
  const action=checkedActions(e.callerActions,d);
  const deferred=!action && deferralRows(e.callerDeferrals,d);
  const inventory=action || deferred || undefined;
  const answers=checkedAnswers(e.readSafety,d);
  const rows=coverage ? [...checkedRules(e.eventRules,d,{direct:true}),...checkedMultiple(e.eventMultiple,d)] : [];
  const complete=rows.map(r=>r.claim).filter(c=>coverage.rows.some(x=>
    x.status==="complete" && x.state===c.state && x.event===c.event));
  const body=[],states=new Map(),gaps=[],caveats=[];
  const add=(state,...lines)=>{
    if (!states.has(state)) states.set(state,[]);
    states.get(state).push(...lines);
  };
  if (start) {
    if (start.writer || start.assignment) body.push(...startRuleLines(e));
    else body.push(...branches("Start",start));
    for (const c of start.cells) add(c.to);
  } else gaps.push("Startup");
  for (const state of inventory?.live??[]) add(state);
  const choices=checkedChoices(e.choices,d);
  const showChoice=c=>{
    for (const x of choices) if (x.state===c.state && x.event===c.event && x.line===c.line)
      add(c.state,"  "+x.message);
  };
  const printed=new Set();
  for (const g of calculationGroups(e.eventRules,d)) {
    const group=complete.filter(c=>c.state===g.state && (c.event===g.event || c.event===g.timer));
    if (group.length!==1+Number(!!g.timer) || group.some(c=>printed.has(c))) continue;
    if (rows.some(r=>group.includes(r.claim) && r.examples?.some(x=>x.work?.requests.length))) continue;
    add(g.state,...g.lines.map(s=>"  "+s));
    group.forEach(c=>printed.add(c));
  }
  for (const c of complete) {
    showChoice(c);
    if (!printed.has(c)) {
      const row=rows.find(r=>r.claim===c);
      const detail=x=>[
        ...workLines(c,x,row.examples??[]),
        ...x.split?["Proved for all competing integer pairs.",...splitLines(x.split)]:[],
        ...x.bands?[bandLine(x)+"."]:[],
        ...disagreementLines(x,row.examples??[]),
      ];
      add(c.state,...branches("  "+eventLabel(c),c,detail),
        ...inputEffectLines(row,d).map(s=>"    "+s));
    }
    for (const x of c.cells) if (!x.terminal) add(x.to);
  }
  // A replay can refer to an entire caller rule only when it has
  // actually been printed, with all its assignments, in this view.
  const replies=replyRows(e,d,answers,complete.filter(c=>!printed.has(c)));
  if (!start && !complete.length && !replies.byState.size && !answers.length && !deferred?.byState?.size) return [];
  if (action) {
    for (const state of action.live) {
      const ignored=action.rows.filter(x=>x.state===state && x.kind==="ignore");
      if (ignored.length) add(state,"  "+ignored.map(x=>x.event).join(", ")+" → ignored");
    }
  } else if (deferred) {
    for (const [state,lines] of deferred.byState) add(state,...lines);
    if (deferred.open.some(r=>r.kind!=="handler")) gaps.push("some implicit ignores and deferrals");
  } else gaps.push("implicit ignores and deferrals");
  for (const row of coverage?.rows??[]) if (row.status!=="complete") {
    // The ranking theorem has its own witnesses. It can survive a gap
    // in a different exit, without granting credit for the whole rule.
    showChoice(row);
    add(row.state,"  "+row.event+" → rule incomplete");
  }
  if (!coverage) gaps.push("caller and alarm inventory");
  for (const [state,lines] of replies.byState) add(state,...lines);
  if (replies.gaps.length) {
    caveats.push("Outside this view · other replies");
    for (const gap of replies.gaps) append(caveats,gap,"  ");
  }
  // Only the checked executable inventory can establish that a machine
  // has no replies or reads. A missing proof alone leaves a gap.
  if (!replies.covered && (coverage?.declaredReplies!==0 || e.replyCoverage || replies.byState.size))
    gaps.push("reply inventory");
  const reads=coverage?.declaredReads;
  if (reads ? reads.length!==answers.length || reads.some(v=>!answers.some(a=>a.view===v)) ||
      (e.readSafety && answers.length!==e.readSafety.versions?.length) :
      !answers.length || answers.length!==e.readSafety?.versions?.length)
    gaps.push("one or more read formulas");
  for (const state of inventory?.finals??[]) add(state);
  for (const {arms} of answers) for (const a of arms) add(a.state);
  for (const [state,lines] of states) {
    const heading=[state+(inventory?.finals.includes(state)?" (final)":"")];
    for (const {view,arms} of answers) {
      const arm=arms.find(x=>x.state===state);
      if (arm) append(heading,view+" = "+answerText(arm.evidence.formula),"  ");
    }
    if (heading.length===1 && heading[0]===state && !lines.length) continue;
    body.push(...heading,...lines);
  }
  const notes=[];
  issues(report,e,x=>notes.push(x),()=>Infinity);
  if (e.currentExecutions.program.ignoredEnforcements)
    notes.push("Executable guards can block these decisions. Graph samples omit guards.");
  const remote=replies.remote;
  if (remote && remote.totals.complete<remote.totals.handlers)
    caveats.push("Complete remote decisions · "+remote.totals.complete+" of "+remote.totals.handlers+
      " explicit handlers. See full review for gaps.");
  const all=[start,...complete,...(remote?.rows??[]).map(r=>r.claim)].filter(Boolean);
  if (all.some(c=>c.boundary?.deferred?.length))
    caveats.push("A deferred event can change the state, requests and alarms again before commit.");
  if (deferred?.rows?.some(x=>x.kind==="defer"))
    caveats.push("Entry can defer an input again. Terminal entry stops replay.");
  if (all.some(c=>c.boundary?.emits)) caveats.push("Host emissions are sampled only.");
  if (all.some(c=>c.peer)) caveats.push("Local handoffs use a compiled peer. Examples simulate the host verifier.");
  if (all.some(c=>c.taskStop)) caveats.push("See the full review for work retired when a task stops.");
  if (replies.visible) caveats.push("Outcome only covers a reply’s destination and read result. It leaves other effects open.");
  if (gaps.length) {
    caveats.push("Outside this view · "+gaps[0]);
    for (const gap of gaps.slice(1)) append(caveats,gap,"  ",", ");
  }
  const dispatch=shortDispatch(report);
  return [...notes,
    "On fresh commits · input is the event or reply. saved before, next after. Stays keep unlisted fields.",
    ...body,...quantityLines(e,d),...offeredRecordLines(e,d),
    ...matchRuleLines(e.matchContrast,d),...claimRuleLines(e.claimContrast,d),
    ...receiptCriterionLines(e.remoteRules,d),...receiptOriginLines(e,d),
    ...replyContrastLines(e.replyContrasts,d,e.remoteRules),...recordAgreementLines(e,d),
    ...contrastSections(e,d).flatMap(({examples})=>examples.map(s=>"SQLite · "+s)),
    ...caveats,...workExclusionLines(e,true),shortWorkerCalls(report),dispatch,
    "Assumes successful reads. Some paths may be unreachable. Queued work may never arrive.",
    "Examples use simulated clocks and services."].filter(Boolean).flatMap(line=>wrap(line));
}

export function decisions(report,out) {
  const lines=decisionLines(report);
  if (!lines.length) return brief(report,out)+"\n  Decision view unavailable. Showing the review summary.";
  return ["ANALYZED  "+report.files[0],...lines.map(s=>"  "+s),
    out?"  Full evidence in "+out+"/report.json":"  Omit --decisions for all checks and assumptions."].join("\n");
}
