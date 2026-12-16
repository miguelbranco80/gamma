// A reading aid for the same review. Never run a separate search or vote
// on the verdict here. Keep visible behavior ahead of internal facts.
import { answerExamples } from "./answer-text.mjs";
import { same } from "./load.mjs";

const short = (s,n=126) => {
  const t = String(s).replace(/\s+/g," ").trim();
  return t.length <= n ? t : t.slice(0,n-1)+"…";
};
const value = x => x === undefined ? "absent" : short(JSON.stringify(x),35);
const when = ms => ms > 0 && ms%1000 === 0 ? ms/1000+"s" : ms+"ms";
const last = xs => xs?.at(-1);
const first = (xs,n=3) => xs.slice(0,n).join(", ")+(xs.length>n?" and "+(xs.length-n)+" more":"");
const path = p => Array.isArray(p) ? p.join(".") : p;
const field = p => String(path(p)).replace(/^views\./,"").replace(/^result\./,"");
function difference(d) {
  const a = value(d.before), b = value(d.after);
  return (d.operation ? d.operation+" " : "")+field(d.path)+
    (a===b ? " differs. See the full values in the report." : " changed from "+a+" to "+b+".");
}

function comparison(r,e,add) {
  const d = e.migrationHistory?.change ?? e.upgrade?.change ?? e.sourceReplay?.change ??
    e.proof?.change ?? e.search?.change ?? e.boundReplay?.trials?.find(t=>t.change)?.change;
  if (d) {
    const old = d===e.migrationHistory?.change || d===e.upgrade?.change;
    const events = d.inputs ?? d.trace ?? d.suffix;
    const steps = events?.map(x => x.event?.kind ?? (x.init ? "start" : x.claimAtMs!=null ? "dispatch" : "pump"));
    add((old?"On reopening saved work, ":"")+difference(d.publicChange ?? d));
    if (steps?.length) add("Replay · "+(steps.length>5 ? "… → " : "")+steps.slice(-5).join(" → ")+
      (last(events).atMs!=null ? " at "+when(last(events).atMs) : ""));
    if (d.publicChange) add(difference(d));
  }
  const guard = e.guardHistories?.witnesses?.[0] ?? e.validatorHistories?.witnesses?.[0];
  if (guard) add("A saved history changed. "+(guard.message ?? guard.reason ?? "Inspect the old checkpoint."));
  if (r.status==="preserved") {
    add("Proved equal decisions, public views and executable guards on fresh starts.");
    add(e.proof.migration?.status==="proved" ? "Proved the checked migration of saved values." :
      "Fresh starts leave older checkpoints and external services outside the proof.");
  } else if (!d && !guard && r.status!=="incompatible") {
    const c = r.changes?.find(c=>c.basis==="declaration") ?? r.changes?.[0];
    if (c) add((c.basis ?? "source")+" · "+c.subject+" "+c.text);
    if (e.proof?.error) add(e.proof.error);
    else if (e.proof?.status==="unverified") add("Equal decisions on fresh starts remain unproved.");
  }
}

function reply({row,field:f,matches,witness}) {
  const to = row.event+" → "+row.to+" (line "+row.lines[0]+")";
  if (!f) return to+" requires matching "+first(matches.map(m=>m.request))+".";
  const read = (x,key) => key ? key.split(".").reduce((a,k)=>a[k],x) : x;
  const asked = value(read(witness.call.payload,f.request));
  const received = value(read(witness.answer,f.answer));
  const sameField = f.answer===f.request;
  const sent = to+" · sent "+f.request+" "+asked;
  return asked===received ? to+" · the values for "+f.request+" differed." :
    sent+", got "+(sameField?"":(f.answer||"reply")+" ")+received+".";
}

function notable(e,r,add) {
  if (e.receiptPaths?.status==="sampled") {
    const s = e.receiptPaths.samples.find(x=>x.difference);
    if (s) {
      const {before,after,path:p} = s.difference;
      add("Same receipt · "+field(p)+" was "+value(before)+" directly and "+value(after)+" after lookup.");
      if (s.control) add("Changing only "+(s.control.field.path.join(".")||"the reply")+" changed only the "+s.control.changed+" answer.");
    }
  }
  const mismatch = r.lossLookups?.flatMap(l=>l.links.filter(x=>x.example?.equal===false).map(x=>({l,x})))[0];
  if (mismatch) {
    const {l,x} = mismatch;
    add("After a lost reply, "+l.write+" used "+x.from+" "+value(x.example.sent)+". "+l.read+" used "+x.to+" "+value(x.example.asked)+".");
  }
  const w = e.releaseWitnesses?.witnesses?.[0];
  if (w) add(w.reply+" sent "+value(w.issued)+". At the close on line "+w.closeLine+" the value was "+value(w.closed)+".");
  const answer = answerExamples(e.currentAnswers)[0];
  if (answer?.rank<=1) add(reply(answer));
  for (const group of [e.currentRenewals,e.currentTimerPaths]) {
    const t = group?.timers?.find(x=>x.sample);
    if (!t) continue;
    const s = t.sample, moved = s.replacement ?? last(s.moves);
    add(t.event+" was due at "+when(s.start.dueAtMs)+". "+(s.event?.kind ?? "Intervening work")+" moved it to "+when(moved.dueAtMs)+".");
    break;
  }
  for (const s of e.currentCutoffs?.sends ?? []) {
    const reach = s.relations.find(k=>k.left==="now" && k.right==="safe_until" && (k.examples?.at || k.examples?.after));
    const drift = s.relations.find(k=>k.left==="safe_until" && (k.examples?.after || k.examples?.before));
    if (reach) {
      const d = reach.examples.after ?? reach.examples.at;
      add(s.operation+" queued at "+when(d.atMs)+" with a dispatch cutoff of "+when(d.safeUntilMs)+".");
    } else if (drift) {
      const d = drift.examples.after ?? drift.examples.before;
      add(s.operation+" had a cutoff of "+when(d.leftMs)+" while "+drift.right+" was "+when(d.rightMs)+".");
    } else continue;
    break;
  }
  const watch = e.timeoutLoops?.rows?.find(x=>x.status==="proved");
  if (watch) {
    const [a,b] = watch.sample.boundaries;
    add("If only timeouts keep arriving and commits succeed, "+watch.operation+" can repeat every "+when(b.atMs-a.atMs)+" in "+watch.from+".");
  }
  const orders = e.orders?.differences?.filter(x=>x.replayed && x.change) ?? [];
  const order = orders.find(x=>x.kind==="reply-reply") ?? orders[0];
  if (order) {
    const names = order.before.map(x=>x.event?.kind).join(" / ");
    add(when(order.atMs)+" · swapping "+names+" in "+order.state+" changed "+field(order.change.path)+".");
  }
  if (answer?.rank===2) add(reply(answer));
}

function recovery(e,r,add) {
  const h = e.recovery;
  if (h?.status!=="sampled") return;
  add("Restart tests · "+h.crashes+" process kills, "+h.redeliveries+" duplicate or stale deliveries ignored.");
  const a = e.batchRecovery;
  if (a?.writeGap) add("One caller got a simulated reply without its record in an earlier Writer write.");
  else if (a?.status==="sampled") add("Both callers kept the expected answers through "+a.cases.length+" extra process kills.");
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
  if (writes.length) add("Proved queue limits per fresh instance · "+first(writes.slice(0,2).map(b=>b.operation+" ≤ "+b.upperBound))+".");
  const work = x.liveWork;
  if (work?.status==="proved" && work.rows.length) {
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

function issues(r,e,add) {
  if (r.error || r.blocked) add(r.error ?? r.blocked);
  for (const part of [e.compatibility,e.currentContract,e.current,e.previous]) {
    const d = part?.diagnostics?.[0];
    if (d) add([d.code,d.line ? "line "+d.line : "",d.message].filter(Boolean).join(" "));
  }
  const stop = e.deadlock;
  if (stop?.status==="replayed") {
    const x = stop.final, event = last(stop.trace);
    add("Stuck in "+x.state+" after "+event.event+(event.ignored?" was ignored":"")+". No pending request, usable timer or handled input.");
  }
  for (const [what,x] of [["Candidate",e.currentExpressions],["Previous",e.previousExpressions]]) {
    const f = x?.firstFailure;
    if (!f) continue;
    add((r.files.length===2 ? what+" · " : "")+"line "+f.target.line+" · "+f.target.label+" failed on "+(f.event??"start")+".");
    add(f.message);
  }
  const c = e.currentContract;
  if (c && c.status!=="no-claims") {
    const bad = c.claims?.find(x=>x.status==="violated");
    if (bad) add("Bounded model · "+bad.name+" at line "+bad.line+" was violated.");
    else if (c.status==="bounded") add("Declared checks passed in the bounded model.");
    else add("Declared checks · "+c.status);
  }
  for (const x of [e.currentExecutions,e.recovery,e.batchRecovery,e.receiptPaths,e.afterLoss?.samples]) {
    if (!["unverified","failed","disagreement"].includes(x?.status)) continue;
    const message = x.error ?? x.disagreement?.error ?? x.failure?.message;
    if (message) add(message);
  }
}

export function brief(r,out) {
  const e = r.evidence, pair = r.files.length===2;
  const lines = [], add = s=>{ const x=short(s); if (!lines.includes(x)) lines.push(x); };
  issues(r,e,add);
  if (pair) comparison(r,e,add);
  if (r.status!=="invalid" && e.currentExecutions?.status==="sampled") {
    if (!pair) notable(e,r,add);
    recovery(e,r,add);
    if (!pair) facts(e,r,add);
  }
  const heading = r.status.toUpperCase()+"  "+short(r.files.join(" → "),96);
  if (!lines.length) add(r.status==="analyzed" ? "Read the full inspection for coverage and open checks." :
    "Read the detailed report for the reason behind this verdict.");
  const limit = 8;
  const body = lines.slice(0,limit);
  if (r.status!=="invalid" && r.status!=="preserved" && e.current)
    body.push("Examples use simulated clocks and services. Intent needs an owner.");
  body.push((lines.length>limit ? (lines.length-limit)+" more highlights. " : "")+
    (out ? "Full evidence in "+short(out,70)+"/report.json" : "Omit --brief for details and assumptions."));
  return [heading,...body.map(line=>"  "+line)].join("\n");
}
