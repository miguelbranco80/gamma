// Which integer values can a pending request actually carry? Optimization
// supplies guesses. Only separate exclusion checks and replayed endpoints
// can establish the range. There may be holes between the endpoints.
import { isolated } from "../core/solver.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { and, numeric, or } from "./induction-logic.mjs";
import { hash, requireThat } from "./load.mjs";
import { solve } from "./source-prefix.mjs";

const limits = {fields:2,solverCalls:36,searchMs:3000,callMs:1500,bisections:8};
const literal = n=>n<0 ? "(- "+(-n)+")" : String(n);
const ask = (op,value)=>isolated("("+op+" score "+literal(value)+")");
const farther = (dir,n)=>ask(dir<0 ? "<" : ">",n);
const check = (dir,n)=>ask("=",n)+farther(dir,n);

function guess(run,base,dir) {
  const objective = dir<0 ? "minimize" : "maximize";
  const response = run(base+"("+objective+" score)\n(check-sat)\n(get-value (score))\n");
  const token = response.match(/^sat\s+\(\(score (\d+|\(- \d+\))\)\)$/)?.[1];
  const value = Number(token?.replace(/^\(- (\d+)\)$/,"-$1"));
  requireThat(Number.isSafeInteger(value),"No safe integer proposal");
  return value;
}

// Nonlinear arithmetic can yield a plausible interior value. Find a
// nearby exclusion by doubling the distance, then bisect that bracket.
// Even a corrected value has to pass the final independent checks.
export function refineEndpoint(run,base,dir,n) {
  const [possible,outside] = run(base+check(dir,n)).split("\n");
  requireThat(possible==="sat","Unattained proposal");
  if (outside==="unsat") return n;
  requireThat(outside==="sat","Inconclusive proposal");
  const steps = Array.from({length:limits.bisections+1},(_,i)=>2**i)
    .filter(k=>Number.isSafeInteger(n+dir*k));
  requireThat(steps.length,"No safe bracket");
  const probes = run(base+steps.map(k=>farther(dir,n+dir*k)).join("")).split("\n");
  let low = 1, high = steps[probes.indexOf("unsat")];
  requireThat(high!==undefined,"No exclusion within the bisection budget");
  while (low<high) {
    const mid = Math.floor((low+high)/2);
    const answer = run(base+farther(dir,n+dir*mid));
    requireThat(answer==="sat" || answer==="unsat","Inconclusive bisection");
    if (answer==="sat") low = mid+1;
    else high = mid;
  }
  return n+dir*high;
}

function targets(jobs) {
  const found = [];
  for (const job of jobs) {
    const {q,row} = job;
    if (!row.example || q.restricted) continue;
    const fields = new Map();
    for (const route of [...q.left,...q.right]) for (const send of route.sends) {
      for (const [field,{term,type}] of Object.entries(send.fields)) {
        if (!numeric(type)) continue;
        const key = JSON.stringify([send.operation,field]);
        if (!fields.has(key)) fields.set(key,{job,operation:send.operation,field,terms:[]});
        fields.get(key).terms.push({when:route.when,term});
      }
    }
    found.push(...fields.values());
  }
  return found;
}

async function endpoint(run,job,target,value,tryGoal,stats,gaps) {
  const {q,seed,row} = job;
  const hit = await tryGoal(seed,q,row.status==="proved" ? true : undefined,stats,gaps,
    target.predicate(literal(value)),run);
  requireThat(hit,"Endpoint did not replay");
  const {candidate,left,right,digest} = hit;
  const orders = [left,right].map(side=>side.outcome.requests);
  const path = target.field.split(".");
  requireThat(orders.some(requests=>requests.some(c=>c.kind===target.operation &&
    path.reduce((x,k)=>x?.[k],c.payload)===value)),"Endpoint absent from SQLite");
  return {value,start:candidate.path[0],pair:candidate.pair,orders,queryDigest:digest};
}

export async function requestRanges({jobs,head,bounds,out,tryGoal,contradiction,parent}) {
  const all = targets(jobs);
  if (!all.length) return;
  const gaps = new Set(), rows = [], expected = [];
  if (all.length>limits.fields) gaps.add("fields");
  const explored = {solverCalls:0,decisions:0,executions:0,compared:0};
  const result = {limits,explored,rows,
    scope:"For this reply pair, when the named command is pending after either order. A proved range has two attained endpoints. Intermediate values may be absent."};
  const stop = performance.now()+limits.searchMs;
  function run(script) {
    const remaining = Math.floor(stop-performance.now());
    requireThat(remaining>0 && explored.solverCalls<limits.solverCalls,"Endpoint search budget");
    explored.solverCalls++;
    const timeout = Math.min(remaining,limits.callMs);
    try { return solve(script,bounds,timeout); }
    catch (e) {
      if (e.code!=="ETIMEDOUT") throw e;
      throw Error("Endpoint solver call "+explored.solverCalls+" timed out at "+timeout+" ms");
    }
  }
  let transcript = head;
  for (const {job,operation,field,terms} of all.slice(0,limits.fields)) {
    const item = {events:job.row.events,parentCheck:job.row.check,operation,field,status:"open"};
    rows.push(item);
    try {
      const predicate = value=>and([job.q.possible,or(terms.map(t=>and([t.when,"(= "+t.term+" "+value+")"])))]);
      const intro = "(push 1)\n(declare-const score Int)\n(assert "+predicate("score")+")\n";
      const base = head+intro;
      const [min,max] = [-1,1].map(dir=>{
        const proposal = guess(run,base,dir);
        const actual = refineEndpoint(run,base,dir,proposal);
        if (actual!==proposal) (item.refined ??= []).push({proposal,candidate:actual});
        return actual;
      });
      requireThat(min<=max,"Contradictory proposals");
      const queries = intro+check(-1,min)+check(1,max)+"(pop 1)\n";
      requireThat(transcript.length+queries.length<=bounds.bytes,"Endpoint transcript budget");
      const answers = run(head+queries);
      requireThat(answers==="sat\nunsat\nsat\nunsat","Endpoint exclusion failed");
      const sample = n=>endpoint(run,job,{operation,field,predicate},n,tryGoal,explored,gaps);
      const lower = await sample(min), upper = min===max ? lower : await sample(max);
      item.check = expected.length;
      expected.push(...answers.split("\n"));
      transcript += queries;
      Object.assign(item,{status:"proved",lower,upper});
    } catch (e) {
      if (contradiction(e)) throw e;
      item.reason = e.message.slice(0,180);
    }
  }
  if (expected.length) {
    const proof = {digest:hash(transcript),expected,parent};
    if (out) {
      proof.file = "reply-request-bounds.smt2";
      writeFileSync(join(out,proof.file),transcript,{flag:"wx"});
    }
    result.proof = proof;
  }
  return {...result,gaps:[...gaps]};
}
