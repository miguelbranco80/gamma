import {show} from "./decision-formula-text.mjs";
import {checkedMultiple} from "./event-multiple.mjs";
import {assignmentLines,duration,transferLines,valueText} from "./event-rule-text.mjs";

function atLaunch(value) {
  if (value.flag) return {...value,yes:atLaunch(value.yes),no:atLaunch(value.no)};
  return value.key==="now" ? {...value,key:"launch time"} : value;
}

function rollback(lines,refusal,names) {
  const {inputs,mask,rule}=refusal;
  if (rule.error==="RefinementError") {
    lines.push("    SQLite · request "+(refusal.site+1)+" "+rule.operation+" L"+rule.line+
      " failed the "+rule.name+" check on "+refusal.field+".");
    if (refusal.replay) lines.push("      The same caller also failed on FIFO replay. "+
      refusal.replay.inputs.at(-1).event.kind+" rolled back and left it buffered.");
  } else {
    const site=refusal.site===undefined ? "" : " (request "+(refusal.site+1)+")";
    lines.push("    SQLite · "+rule.name+" L"+rule.line+" rejected "+rule.operation+site+" with "+names(mask)+" active.");
  }
  for (const {atMs,init,event} of inputs) {
    const data=init??event?.payload;
    const step="      At "+atMs+" ms · "+(init?"start":event.kind);
    const full=step+(data===undefined?"":" "+JSON.stringify(data));
    lines.push(full.length<=126 ? full : step+" · see report.json for values");
  }
  lines.push("      The last step rolled back. State, receipts, queues and timers were unchanged.");
}

export function multipleLines(report,digest) {
  const rows=checkedMultiple(report,digest);
  if (!rows.length) return [];
  const lines=["Proved for committed decisions · queue the active requests in the order shown.",
    "  Input and saved values are read at the decision. A queued request can expire or be cancelled before delivery."];
  if (rows.some(r=>r.admission?.status==="proved"))
    lines.push("  Fresh runs start at init with no migration or restoration. Other checks or errors can still block commit.");
  if (rows.some(r=>r.claim.boundary?.guarded && r.admission?.status!=="proved"))
    lines.push("  Guards may reject the whole transaction. Each SQLite example checks one combination together.");
  if (rows.some(r=>r.claim.boundary?.deferred.length))
    lines.push("  Later FIFO replays can change the state, requests or timers before commit.");
  if (rows.some(r=>r.claim.boundary?.emits))
    lines.push("  Host emissions are checked on examples only.");
  for (const {claim,examples,replays,admission} of rows) {
    const [c]=claim.cells;
    const event=claim.outside ? "deferred alarm "+claim.event : !claim.timer ? "caller "+claim.event :
      "alarm "+claim.event+(claim.deferredFrom ? " (direct or replayed)" : " after "+duration(claim.delayMs));
    const state=c.entered ? c.terminal?"finish in ":"enter " : "stay in ";
    lines.push("  "+claim.state+" · "+event+" L"+claim.line+" → "+state+c.to+".");
    lines.push(...transferLines(claim,examples,replays));
    if (c.arm) lines.push("    Arm "+c.arm.event+" in "+duration(c.arm.delayMs)+".");
    const values=c.values.map(v=>({...v,field:v.field.replace(/\.#as_\w+/,".value")}));
    for (const line of assignmentLines({...c,values})) lines.push("    "+line);
    for (const [i,q] of c.requests.entries()) {
      const when=q.when ? " if "+show(["and",...q.when]) : "";
      lines.push("    "+(i+1)+". "+q.operation+" ("+q.kind+") L"+q.line+when+".");
      for (const line of assignmentLines({...q,unknown:[]})) lines.push("       "+line);
    }
    const names=mask=>claim.activations.find(a=>a.mask===mask).sites.map(i=>i+1).join(" + ") || "no requests";
    const cases=examples.map(e=>names(e.mask)).join(", ");
    lines.push("    SQLite examples by request number · "+cases+"."+(replays?" Plus "+replays.length+(replays.length===1?" FIFO trial.":" FIFO trials."):""));
    if (admission?.status==="proved") {
      const checks=admission.sites.some(x=>x.rules.length) ? " and context-dependent guards" : "";
      lines.push("    Proved on fresh runs · all active requests pass payload validation"+checks+" together.");
      for (const {field,present,value,type} of admission.fields) {
        const name=field.replace(".#Some",".value");
        const prefix=present ? "When present, " : "";
        lines.push("      "+prefix+name+" = "+valueText(atLaunch(value),type)+".");
      }
    } else if (admission?.status==="refused") {
      for (const trial of admission.refusals) rollback(lines,trial,names);
    } else if (admission) lines.push("    Joint admission remains open. The examples cover only the inputs tried.");
    if (claim.freshExcluded.length) {
      const excluded=claim.freshExcluded.map(names);
      lines.push("    From init without migration or restoration, these combinations are unreachable · "+excluded.join(", ")+".");
    }
  }
  return lines;
}
