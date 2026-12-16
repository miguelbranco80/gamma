import { inductionPlan } from "./induction.mjs";
import { proveLoss } from "./loss-proof.mjs";
import { observeLoss } from "./loss-samples.mjs";

export function afterLoss(compiler,file,facts,recovery,out) {
  if (facts?.status !== "proved" || !facts.requests.some(r => r.kind === "write")) return;
  try {
    const plan = inductionPlan(compiler,file,facts.digest,{exchange:true});
    const result = proveLoss(plan,out);
    if (result && recovery?.status === "sampled") {
      try { observeLoss(result,recovery); }
      catch (error) {
        for (const row of result.rows) {
          delete row.sample;
          delete row.concurrentSample;
        }
        result.samples = {status:"unverified",error:error.message.slice(0,280)};
      }
    }
    return result;
  } catch (error) { return {status:"unverified", error:error.message.slice(0,280)}; }
}

const clip = text => text.length <= 120 ? text : text.slice(0,119) + "…";
const list = names => clip(names.join(", "));
const value = v => clip(JSON.stringify(v));

function example(row,recovery,log) {
  const {caseIndex,outcomeIndex,stepIndex,lossIndex,issueIndex,bodyChanged,unmatched} = row.sample;
  const c = recovery.cases[caseIndex], first = c.interrupted;
  const {trace} = c.recovery.outcomes[outcomeIndex], last = trace[stepIndex];
  const path = trace.slice(lossIndex+1,issueIndex+1).filter(s => s.event).map(s => s.event);
  log("    Restart after #" + first.attemptId, "→", ...(path.length ? [clip(path.join(" → ")), "→"] : []),
    row.operation, "#" + last.attemptId, "at", last.atMs, "ms.");
  if (unmatched.length) {
    if (row.kind === "write") {
      const differences = unmatched.map(f => f.field + " " + value(f.prior[0].value) + " → " + value(f.value));
      log("    Changed on restart ·",list(differences));
    } else {
      const {field,prior,value:next} = unmatched[0];
      log("    " + field, "was", value(next) + ".", "Earlier", list(prior.map(p => p.name+" = "+value(p.value))) +
        ". Is that intended?");
    }
  } else if (bodyChanged) log("    The complete write payload changed outside the fields listed.");
}

export function printAfterLoss(result,recovery,pair,log = console.log) {
  if (!result) return;
  if (result.status === "unverified") { log("  Could not compare later requests after a lost reply.",result.error); return; }
  if (result.status === "disagreement") { log("  Restart contradicted the comparison on",result.samples.contradiction.field); return; }
  if (result.samples?.error) log("  Could not match the restart evidence.",result.samples.error);
  const changes = x => x?.bodyChanged || x?.unmatched.length;
  const differs = r => changes(r.sample) || changes(r.concurrentSample);
  const priority = r => differs(r) ? 0 : (r.sample || r.concurrentSample ? 0 : 2) + (r.kind === "write" ? 1 : 2);
  const show = result.rows.filter(r => pair ? differs(r) : !r.direct || r.kind === "write" || differs(r))
    .sort((a,b) => priority(a)-priority(b));
  if (!show.length) return;
  log("  After TimedOut or UncertainCrash · source comparisons if both requests are queued");
  for (const row of show.slice(0,2)) {
    const kept = [], until = [], open = [];
    for (const f of row.fields) {
      const names = links => links.map(l => row.kind === "write" ? f.name : f.name + " = earlier " + l.from);
      if (f.equal.length) kept.push(...names(f.equal));
      else if (f.beforeReply) until.push(...names(f.beforeReply));
      else open.push(f.name);
    }
    log("   ",row.write,"→",row.operation,"L"+row.lines.join(","),row.direct ? "in the loss handler" : "in a later decision");
    if (kept.length) log("    Proved",row.kind === "write" ? "unchanged" : "equal", "·", list(kept));
    if (until.length) log("    Proved before the next local reply ·",list(until));
    if (open.length) log("    Equality open ·",list(open));
    if (row.concurrentSample && (changes(row.concurrentSample) || !row.sample)) {
      log("    Other work was outstanding when the process died.");
      example({...row,sample:row.concurrentSample},recovery,log);
    } else if (row.sample) example(row,recovery,log);
    else if (recovery) log("    No matched restart sample.");
  }
  if (result.samples?.skippedConcurrent?.length) {
    const {matchedCases,cancelled,observations} = result.samples.concurrent;
    log("  With other requests live · matching crash histories",matchedCases.length,
      "· later comparisons",observations,"· cancellations without reply",cancelled.length);
    log("    Order alone cannot tell which earlier request a later send concerns.");
  }
  log("  One fresh instance. Only the service knows which values identify a request.");
}
