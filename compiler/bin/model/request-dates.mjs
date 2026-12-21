// Compare safe_until to the dates in the outgoing payload. A date is
// just a field until someone supplies its intended meaning.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { dateFields, dateLaw } from "./date-equation.mjs";
import { inductionPlan } from "./induction.mjs";
import { and, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { sampleDates } from "./request-date-replay.mjs";

const bounds = { ...prefixLimits,paths:96,perGoal:24,assignments:24,
  fields:8,sites:128,decisions:384,runs:96 };

function inventory(plan) {
  const sites = [];
  for (const h of plan.handlers) for (const r of h.routes) for (const s of r.sends) {
    if (s.kind !== "write") continue;
    sites.push({ h,r,s });
  }
  const rows = [];
  const key = ({ h,s }) => JSON.stringify([h.from,h.event,s.operation]);
  for (const group of Map.groupBy(sites,key).values()) {
    const { h,s } = group[0];
    const fields = dateFields(s);
    if (fields.length < 2 || !group.some(x => Object.hasOwn(x.s,"safeUntil"))) continue;
    requireThat(fields.length <= bounds.fields && group.length <= bounds.sites,"Too many request dates");
    rows.push({ group,row:{ state:h.from,event:h.event,operation:s.operation,fields,
      lines:[...new Set(group.map(x => x.s.line))],conditional:[],samples:[] } });
  }
  return rows;
}

function prove(plan,items,out) {
  let script = plan.smt;
  const checks = [], goals = [];
  for (const { group,row } of items) {
    const { fields } = row;
    row.check = checks.length;
    script += "; " + [row.state,row.event,row.operation,...fields].join(" ") + "\n";
    for (const name of ["possible","minimum","maximum",...fields]) {
      const cases = group.map(({ h,r,s }) => {
        const active = and([h.domain,r.when,s.when]);
        // An unknown term cannot exclude a violating request.
        if (name === "possible") return active;
        const property = dateLaw(s,fields,name);
        if (!property) return active;
        return and([active,"(not " + property + ")"]);
      });
      script += isolated(or(cases));
      checks.push({ row,name });
      requireThat(script.length <= bounds.bytes && checks.length <= 512,"Request date comparison budget");
    }
    // Seek a separate execution with each date strictly earliest.
    // The rest of the request and the timer decision remain symbolic.
    for (const { h,r,s } of group) for (const field of fields) {
      const at = s.fields[field];
      if (!at || !fields.every(k => s.fields[k])) continue;
      const earliest = fields.filter(k => k !== field).map(k => "(< " + at + " " + s.fields[k] + ")");
      const goal = and([r.when,s.when,"(< " + h.vars.now + " " + at + ")",...earliest]);
      // When possible, leave room for a handoff strictly after this
      // date and before every other date and the cutoff. A one-tick
      // gap still admits the ordinary equality trial.
      const next = "(+ " + at + " 1)";
      const prefer = s.safeUntil && and([s.safeUntil,...fields.filter(k=>k!==field).map(k=>s.fields[k])]
        .map(t=>"(< " + next + " " + t + ")"));
      goals.push({ h,goal,prefer,target:{ row,field } });
    }
  }
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length === checks.length && answers.every(a => ["sat","unsat","unknown"].includes(a)),
    "Incomplete request date checks");
  for (const [i,{ row,name }] of checks.entries()) {
    if (answers[row.check] === "sat" && answers[i] === "unsat") row.conditional.push(name);
  }
  for (const g of goals) {
    const { row,field } = g.target;
    if (row.conditional.includes("minimum") || row.conditional.includes(field)) delete g.prefer;
  }
  const proof = { digest:hash(script),expected:answers };
  if (out) {
    proof.file = "request-dates.smt2";
    writeFileSync(join(out,proof.file),script,{ flag:"wx" });
  }
  return { goals,proof };
}

export async function requestDates(compiler,file,digest,out) {
  const gaps = new Set();
  const result = { status:"unverified",bounds,explored:{ paths:0,satisfiable:0,assignments:0,decisions:0,runs:0 },
    scope:"On successful decisions, compare the cutoff with projected outgoing Instant fields. Minimum and maximum range over just those fields. Trusts the scalar translation and Z3.",
    limits:"Fresh SQLite instances, one worker. The clock can advance after a claim. An adapter call is a simulated handoff, with no assertion about the recipient or the purpose of any date." };
  try {
    const plan = inductionPlan(compiler,file,digest);
    const items = inventory(plan);
    if (!items.length) return;
    const { goals,proof } = prove(plan,items,out);
    result.proof = proof;
    result.rows = items.map(x=>x.row);
    await sampleDates(compiler,file,plan,goals,result,gaps);
    for (const row of result.rows) {
      row.proved = !result.disagreement && row.samples.length ? row.conditional : [];
      row.status = row.proved.length ? "proved" : row.samples.length ? "sampled" : "unverified";
    }
    result.status = result.disagreement ? "disagreement" : "analyzed";
  } catch (e) { result.error = e.message.slice(0,240); }
  return { ...result,gaps:[...gaps] };
}
