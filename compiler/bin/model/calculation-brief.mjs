// Keep the opening, choice, reply and entire display together. Fall
// back to individual findings if any step has a different scope.
import {calculationResults} from "./calculation-results.mjs";
import {calculationGroups} from "./event-calculation-text.mjs";
import {checkedEvents} from "./event-coverage.mjs";
import {checkedOpening} from "./event-opening.mjs";
import {ranges,relative} from "./event-opening-text.mjs";
import {checkedRules} from "./event-replay.mjs";
import {same} from "./load.mjs";
import {shortWorkerCalls} from "./worker-calls.mjs";

function opening({bounds,state,cutoffMs}) {
  const byPath=new Map();
  for (const {field,intervals} of bounds) {
    const names=field.split("."), key=names.pop(), path=names.join(".");
    if (!byPath.has(path)) byPath.set(path,[]);
    byPath.get(path).push(key+" "+ranges(intervals));
  }
  const [a,b]=byPath.keys();
  if (byPath.size!==2 || !same(byPath.get(a),byPath.get(b))) return;
  return "Open "+state+". "+a+" and "+b+" accept "+byPath.get(a).join(", ")+
    ". saved = "+relative(cutoffMs)+".";
}

export function calculationBrief(r,digest) {
  const e=r.evidence;
  if (r.files.length!==1 || r.status!=="analyzed" || e.currentInduction?.digest!==digest ||
      e.currentExecutions?.program?.digest!==digest || e.currentExecutions.program.ignoredEnforcements!==0) return [];
  const start=checkedOpening(e.eventOpening,digest);
  if (!start?.reactions || start.requests.length) return [];
  const events=checkedEvents(e,digest), [group,more]=calculationGroups(e.eventRules,digest);
  if (!group || more || events?.totals.handlers!==2 || events.totals.complete!==2 ||
      group.state!==start.state || group.event!==start.caller || group.timer!==start.alarm) return [];
  const rules=checkedRules(e.eventRules,digest,{direct:true});
  const caller=rules.find(x=>x.event===group.event), timer=rules.find(x=>x.event===group.timer);
  const active=caller?.claim.cells.find(c=>c.calculation);
  if (rules.length!==2 || !active?.queue || timer?.claim.delayMs!==start.delayMs ||
      !same(start.reactions.live.toSorted(),[start.state,active.to].sort()) ||
      !start.reactions.rows.some(x=>x.state===active.to && x.event===group.event && x.kind==="ignore")) return [];
  const {start:first,caller:next,later}=e.eventOpening.example;
  if (next.state.tag!==active.to || !later?.decisions[0].ignored || later.state.tag!==active.to) return [];
  const writes=e.workerCalls?.writes;
  if (!shortWorkerCalls(r) || writes?.length!==1 || writes[0].upperBound!==1 ||
      writes[0].operation!==group.operation || e.workerCalls.reads.length) return [];
  const issued=opening(start);
  const out=calculationResults(e,digest,start,active,[first,next,later,...caller.examples,...timer.examples]);
  if (!issued || !out) return [];
  const limit=group.operation+" ≤ 1 adapter call across restarts.";
  const lines=[issued,...group.lines,out.phases+" "+limit,out.check,out.others+" "+out.shown];
  return lines.length<=9 && lines.every(s=>s.length<=126 && s.trim().replace(/\s+/g," ")===s)?lines:[];
}
