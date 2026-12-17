// When two events queue the same operation, a trace with tied clocks
// cannot tell whether a cutoff was retained or set anew. Prove the
// equation at each send, including all conditional and repeated sends.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const bounds = { bytes:4 << 20, routes:1024, offsets:32, checks:2048 };
const key = r => JSON.stringify([r.state,r.operation]);
const query = test => "(push 1)\n(assert "+test+")\n(check-sat)\n(pop 1)\n";
const plus = clock => clock && "(+ "+clock+" offset)";
const different = (a,b) => a && b ? "(distinct "+a+" "+b+")" : "true";

// Opening means init or the last transition from a DIFFERENT state.
// A stay *or re-entry* must preserve the field. No timer, monotonic
// clock, assumed reachability or successful evaluation is used here.
function opening(routes,state,field) {
  const starts = [], bad = [], sources = new Map();
  for (const {h,r} of routes) {
    if (r.to!==state) continue;
    const when = and([h.domain,r.when]);
    const start = h.from!==state;
    if (start) {
      requireThat(r.entered,"A stay changed the state tag");
      starts.push(when);
      sources.set(JSON.stringify([h.from,h.event]),{from:h.from,event:h.event});
    }
    bad.push(and([when,different(r.updates[field],start ? plus(h.vars.now) : h.vars[field])]));
  }
  return {starts,bad,sources:[...sources.values()]};
}

function prove(plan,groups,out) {
  requireThat(!plan.gaps.length,"Incomplete source projection");
  const routes = plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  requireThat(routes.length<=bounds.routes,"Too many deadline routes");
  // Constants only suggest offsets. Capping the suggestions does not
  // restrict the decision clocks, inputs or control paths checked.
  const offsets = [0,...plan.constants.filter(n=>Number.isSafeInteger(n) && n>0)].slice(0,bounds.offsets);
  const checks = [], rows = [];
  let script = plan.smt, count = 0;
  for (const group of groups) for (const row of group) {
    const {state,event,operation} = row;
    const sites = routes.filter(({h})=>h.from===state && h.event===event)
      .flatMap(({h,r})=>r.sends.filter(s=>s.operation===operation).map(s=>({h,r,s})));
    const record = {state,event,operation,lines:row.lines};
    rows.push(record);
    if (sites.some(({s})=>!s.when || !s.safeUntil)) continue;
    // Prior queue comparisons only nominate saved fields. Check the
    // link again here on every occurrence in every matching handler.
    function ask(field,comparison) {
      const {starts,bad,sources} = field ? opening(routes,state,field) : {bad:[]};
      const issues = [];
      for (const {h,r,s} of sites) {
        const when = and([h.domain,r.when,s.when]);
        const date = field ? h.vars[field] : plus(h.vars.now);
        const failure = !comparison ? different(s.safeUntil,date) : date && h.vars.now ?
          "("+(comparison==="<" ? ">=" : ">")+" "+h.vars.now+" "+date+")" : "true";
        issues.push(when);
        bad.push(and([when,failure]));
      }
      const name = "bad"+checks.length;
      const check = count;
      count += 1+offsets.length;
      requireThat(count<=bounds.checks,"Too many deadline checks");
      script += "; "+[state,event,operation,comparison ?? "cutoff",field ?? "now"].join(" ")+"\n"+
        "(define-fun "+name+" ((offset Int)) Bool "+or(bad)+")\n"+
        query(and([or(issues),...(starts ? [or(starts)] : [])]))+
        offsets.map(n=>query("("+name+" "+n+")")).join("");
      requireThat(script.length<=bounds.bytes,"Deadline query too large");
      checks.push({record,check,field,sources,comparison});
    }
    for (const {left,right,possible} of row.relations) {
      if (right==="safe_until" || right.includes("#")) continue;
      if (left==="safe_until" && possible.join()==="at") ask(right);
      if (left==="now" && possible[0]==="before" && !possible.includes("after"))
        ask(right,possible.includes("at") ? "<=" : "<");
    }
    ask();
  }
  requireThat(count>0,"No projected cutoffs");
  const expected = solve(script,bounds).split("\n");
  requireThat(expected.length===count && expected.every(x=>["sat","unsat","unknown"].includes(x)),
    "Incomplete deadline checks");
  for (const {record,check,field,sources,comparison} of checks) {
    if (expected[check]!=="sat") continue;
    const offsetMs = offsets.find((n,i)=>expected[check+1+i]==="unsat");
    if (offsetMs===undefined) continue;
    const fact = {check,anchor:field ? "opening" : "queue",field,sources,offsetMs,comparison};
    if (!comparison) record.cutoff ??= fact;
    else if (!record.bound || offsetMs<record.bound.offsetMs) record.bound = fact;
  }
  const digest = hash(script);
  const proof = {digest,expected,offsets,labels:hash(JSON.stringify([plan.digest,digest,rows]))};
  if (out) {
    proof.file = "issue-origins.smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return {proof,rows};
}

export function issueOrigins(plan,report,out) {
  if (report?.status!=="analyzed" || !plan.digest || plan.digest!==report.program?.digest) return;
  const groups = [...Map.groupBy(report.sends.filter(r=>r.state),key).values()].filter(rs=>rs.length>=2);
  if (!groups.length) return;
  const result = {digest:plan.digest,bounds,status:"unverified",
    scope:"Successful decisions in fresh runs. If this event queues the named operation, its cutoff equals the indicated decision clock plus the offset. Opening means initialization or the last transition from another state. A bound is necessary for queuing.",
    limits:"Trusts the scalar translation and Z3. No reachability, guard sufficiency, timer timing, dispatch, recipient or upgrade guarantee."};
  try {
    const {proof,rows} = prove(plan,groups,out);
    for (const [i,row] of groups.flat().entries()) {
      for (const fact of [rows[i].cutoff,rows[i].bound].filter(Boolean)) for (const f of row.relations) {
        for (const e of Object.values(f.examples)) {
          const origin = fact.field ? e.openedAtMs : e.atMs;
          const date = origin+fact.offsetMs;
          const ok = fact.comparison==="<" ? e.atMs<date : fact.comparison==="<=" ? e.atMs<=date : date===e.safeUntilMs;
          if (!Number.isSafeInteger(date) || !ok || (fact.field===f.right && date!==e.rightMs))
            return {...result,proof,rows,status:"disagreement",disagreement:{row:rows[i],fact,example:e}};
        }
      }
    }
    return {...result,proof,rows,status:"analyzed"};
  } catch (e) { return {...result,error:e.message.slice(0,220)}; }
}
