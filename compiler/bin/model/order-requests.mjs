import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, requireThat, same } from "./load.mjs";
import { requestFormula, requestSeeds } from "./order-request-formula.mjs";
import { solve } from "./source-prefix.mjs";
import { requestRanges } from "./order-ranges.mjs";

const test = s=>"(push 1)\n(assert "+s+")\n(check-sat)\n(pop 1)\n";
const observed = run=>({requests:run.outcome.requests,issued:run.issued,
  attempts:run.steps.map(s=>({attemptId:s.event.attemptId,status:s.status}))});

// Keep this theorem separate from terminal equality. It permits a
// cancelled sibling, an active timer and unfinished work.
export async function requestOrders({plan,p,bounds,head,out,report,record,tryGoal,contradiction}) {
  const gaps = new Set(), checks = [], jobs = [];
  const seeds = requestSeeds(plan,p,bounds,gaps);
  if (!seeds.length) return;
  const explored = {decisions:0,executions:0,compared:0,different:0};
  const result = {checks,explored,
    scope:"Same fresh start, named ordinary answers on the original two attempts, same instant, no other action. Compare ordered pending command fields after both deliveries, including retirement by the first.",
    limits:"Successful executions only. Timers do not fire between answers. Excludes attempt numbers, cancelled work, intermediate states, caller views, delivery and intent. Trusts scalar projection and Z3."};
  let script = head;
  for (const seed of seeds) {
    const row = {state:seed.state,events:seed.pair.map(s=>s.event.kind),status:"open"};
    checks.push(row);
    try {
      const q = requestFormula(plan,p,seed,bounds);
      const part = q.questions.map(test).join("");
      requireThat(script.length+part.length<=bounds.bytes,"Request order budget");
      row.check = jobs.length*2;
      jobs.push({row,seed,q});
      script += part;
    } catch (e) { row.reason = e.message.slice(0,150); }
  }
  if (!jobs.length) return {...result,gaps:[...gaps]};
  const answers = solve(script,bounds).split("\n");
  requireThat(answers.length===jobs.length*2 && answers.every(v=>["sat","unsat","unknown"].includes(v)),
    "Incomplete request order checks");
  result.proof = {digest:hash(script),expected:answers,questions:["pending request in either order","different requests"]};
  if (out) {
    result.proof.file = "reply-requests.smt2";
    writeFileSync(join(out,result.proof.file),script,{flag:"wx"});
  }
  for (const {row,seed,q} of jobs) {
    const [possible,different] = answers.slice(row.check,row.check+2);
    if (possible!=="sat" || different==="unknown") {
      row.reason = possible==="unsat" ? "No eligible pending command" : "Inconclusive source check";
      continue;
    }
    const proved = different==="unsat";
    if (proved && q.restricted) {
      row.reason = "Outside the request proof";
      continue;
    }
    const sampled = report.differences.some(d=>d.state===row.state && d.path.length===1 && !d.followup &&
      same(row.events,d.before.map(s=>s.event.kind)) && !same(d.outcomes[0].requests,d.outcomes[1].requests));
    if (proved) requireThat(!sampled,"Stored order sample contradicts request agreement");
    const hit = await tryGoal(seed,q,proved,explored,gaps);
    if (!hit) { row.reason = "No confirming pair in SQLite"; continue; }
    const {candidate,left,right,change} = hit;
    row.example = {path:candidate.path,pair:candidate.pair,calls:left.common.calls,
      orders:[observed(left),observed(right)]};
    row.queryDigest = hit.digest;
    row.status = proved ? "proved" : "different";
    if (change) {
      explored.different++;
      row.change = change;
      if (!q.restricted || !sampled) record(candidate,left,right,change);
    }
  }
  if (explored.executions>=bounds.executions || explored.decisions>=bounds.decisions) gaps.add("execution budget");
  const ranges = await requestRanges({jobs,head,bounds,out,tryGoal,contradiction,parent:result.proof.digest});
  if (ranges) result.ranges = ranges;
  return {...result,gaps:[...gaps]};
}
