// The first successful decision queuing a method sets a ghost timestamp.
// A reply, cancellation, restart or change of lane never starts it over.
// Keep "never queued" separate from "queued but no saved copy is known".
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or } from "./induction-logic.mjs";
import { hash, methodOf, requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const bounds = { methods:12, states:96, routes:1024, transfers:8192, copies:256, bytes:4 << 20 };
const site = (h,s) => ({ state:h.from,event:h.event,line:s.line,route:s.operation });
const sameHandler = (a,b) => a.state===b.state && a.event===b.event && a.route===b.operation;
const equal = (x,y) => {
  requireThat(x && y,"Missing date projection");
  return "(= "+x+" "+y+")";
};
const not = term => "(not "+term+")";

// The same clock expression may be evaluated twice within one decision.
// Also try transformed copies such as a saved instant plus zero. These
// suggestions are optional and the final proof uses the original terms.
function aliases(plan,steps,dates) {
  const hints = new Map(), probes = [];
  let script = plan.smt;
  paths: for (const {h,r,sends} of steps) {
    const sources = new Set([...(dates.get(h.from) ?? []).map(k=>h.vars[k]),...sends.map(s=>s.safeUntil)]);
    const targets = new Set(dates.get(r.to).map(k=>r.updates[k]));
    for (const from of sources) for (const to of targets) {
      if (!from || !to || from===to) continue;
      const query = "(push 1)\n(assert "+and([h.domain,r.when,not(equal(from,to))])+")\n(check-sat)\n(pop 1)\n";
      if (probes.length>=bounds.copies || script.length+query.length>bounds.bytes) break paths;
      script += query;
      probes.push({r,from,to});
    }
  }
  if (probes.length) {
    const answers = solve(script,bounds).split("\n");
    for (const [i,{r,from,to}] of probes.entries()) if (answers[i]==="unsat") {
      if (!hints.has(r)) hints.set(r,[]);
      hints.get(r).push({from,to});
    }
  }
  return hints;
}

// Suggest an invariant from exact copies. A join can only drop a copy.
// There is no dependence on the bounded control graph or a prior run.
function carry(plan,steps) {
  const fresh = new Set([null]), issued = new Map();
  const dates = new Map(plan.states.map(({tag,shape}) => [tag,Object.keys(shape)
    .filter(k=>shape[k]==="Instant" && !k.includes("#"))]));
  const hints = aliases(plan,steps,dates);
  const outgoing = Map.groupBy(steps,step=>step.h.from);
  const work = new Set([null]);
  let transfers = 0;
  while (work.size) {
    const [state] = work;
    work.delete(state);
    for (const {h,r,sends} of outgoing.get(state) ?? []) {
      requireThat(++transfers<=bounds.transfers,"Dispatch window propagation limit");
      function remember(terms) {
        const known = issued.get(r.to);
        const copied = term => terms.has(term) || hints.get(r)?.some(({from,to})=>to===term && terms.has(from));
        const kept = dates.get(r.to).filter(k=>r.updates[k] && copied(r.updates[k]) && (!known || known.has(k)));
        if (kept.length===known?.size) return;
        issued.set(r.to,new Set(kept));
        work.add(r.to);
      }
      if (fresh.has(state)) {
        if (!sends.some(s=>s.when==="true") && !fresh.has(r.to)) {
          fresh.add(r.to);
          work.add(r.to);
        }
        if (sends.length) remember(new Set(sends.map(s=>s.safeUntil)));
      }
      if (issued.has(state)) remember(new Set([...issued.get(state)].map(k=>h.vars[k])));
    }
  }
  return { fresh,issued };
}

function check(plan,operation,rows,index,out) {
  const steps = plan.handlers.flatMap(h=>h.routes.map(r=>({ h,r,
    sends:r.sends.filter(s=>methodOf(s.operation)===operation) })));
  const result = { operation,status:"open" };
  try {
    const tags = new Set(plan.states.map(s=>s.tag));
    requireThat(tags.size===plan.states.length && !tags.has(null) && tags.size<=bounds.states &&
      steps.length<=bounds.routes && steps.every(({h,r})=>tags.has(r.to) && (h.from===null || tags.has(h.from))),
      "Unsupported dispatch window graph");
    requireThat(steps.every(x=>x.sends.every(s=>s.safeUntil && s.when)),"Missing or opaque dispatch cutoff");
    const { fresh,issued } = carry(plan,steps);
    const sites = seen => steps.flatMap(({h,sends})=>seen.has(h.from) ? sends.map(s=>site(h,s)) : []);
    result.firstSites = sites(fresh);
    result.laterSites = sites(issued);
    result.copies = [...issued].map(([state,fields])=>({ state,fields:[...fields] }));

    // Use one confirmed first issue to propose a number. Even the first
    // site is checked again with symbolic inputs and a symbolic clock.
    const sample = row=>row?.relations.find(f=>f.left==="now" && f.right==="safe_until")?.examples.before;
    const origin = rows.find(row=>result.firstSites.some(s=>sameHandler(s,row)) &&
      !result.laterSites.some(s=>sameHandler(s,row)) && sample(row));
    const example = sample(origin);
    requireThat(example,"No confirmed first issue with a positive offset");
    const { trace,attemptId,atMs,safeUntilMs } = example;
    const offset = safeUntilMs-atMs;
    requireThat(Number.isSafeInteger(offset) && offset>0,"Unsupported offset");
    result.example = { route:origin.operation,trace,attemptId,atMs,safeUntilMs };

    // Recheck phase reachability, every candidate equality and every
    // conditional occurrence in one induction. The ghost is unconstrained
    // except for saved copies proved on every incoming issued path.
    const ghost = "firstCutoff";
    let script = plan.smt+"\n; "+operation+" across all lanes. Check a possible first issue, then any induction failure.\n"+
      "(declare-const "+ghost+" Int)\n(define-fun offsetMs () Int "+offset+")\n";
    const first = [], violations = [];
    for (const {h,r,sends} of steps) {
      const assumptions = [h.domain,r.when];
      const same = (vars,state,deadline) => issued.has(state) ?
        and([...issued.get(state)].map(k=>equal(vars[k],deadline))) : "false";
      const preserved = deadline => and(sends.map(s=>"(=> "+s.when+" "+equal(s.safeUntil,deadline)+")"));
      function ensure(when,claim,phase) {
        const name = "bad"+violations.length;
        script += "; "+phase+" at L"+h.line+" -> L"+r.line+"\n(define-fun "+name+" () Bool "+
          and([...assumptions,when,not(claim)])+")\n";
        violations.push(name);
      }
      if (fresh.has(h.from)) {
        const active = or(sends.map(s=>s.when));
        if (!fresh.has(r.to)) ensure(not(active),"false","still fresh");
        if (sends.length) {
          requireThat(h.vars.now,"Missing issue clock");
          const deadline = "(+ "+h.vars.now+" offsetMs)";
          first.push(and([...assumptions,active]));
          ensure(active,and([preserved(deadline),same(r.updates,r.to,deadline)]),"first issue");
        }
      }
      if (issued.has(h.from))
        ensure(same(h.vars,h.from,ghost),and([preserved(ghost),same(r.updates,r.to,ghost)]),"already issued");
      requireThat(script.length<=bounds.bytes,"Dispatch window query too large");
    }
    script += [first,violations].map(terms=>"(push 1)\n(assert "+or(terms)+")\n(check-sat)\n(pop 1)\n").join("");
    const expected = solve(script,bounds).split("\n");
    requireThat(expected.length===2 && expected.every(s=>s==="sat" || s==="unsat"),"Incomplete dispatch window check");
    const proof = { digest:hash(script),expected };
    if (out) {
      proof.file = "dispatch-window-"+index+".smt2";
      writeFileSync(join(out,proof.file),script,{ flag:"wx" });
    }
    result.proof = proof;
    if (expected[0]==="sat" && expected[1]==="unsat") {
      result.status = "proved";
      result.offsetMs = offset;
    } else result.reason = "A common offset and preservation across every decision were not established";
  } catch (e) { result.reason = e.message.slice(0,240); }
  return result;
}

export function dispatchWindows(plan,report,out) {
  if (report?.status!=="analyzed" || !plan.digest || plan.digest!==report.program?.digest) return;
  const groups = Map.groupBy(report.sends,r=>methodOf(r.operation));
  return { digest:plan.digest,bounds,omitted:Math.max(0,groups.size-bounds.methods),
    scope:"All successful decisions per fresh instance on validated inputs and safe clocks. " +
      "For each proved method across lanes, safe_until equals the first queueing decision's clock plus the offset. " +
      "Sites are possible origins or later issues. One SQLite observation proposes the offset. " +
      "The runner's dispatch check requires now < safe_until. A later issue may already be expired. " +
      "No promise of a retry, handoff time or recipient result.",
    rows:[...groups].slice(0,bounds.methods).map(([op,rows],i)=>check(plan,op,rows,i,out)) };
}
