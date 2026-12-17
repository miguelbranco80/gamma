// Vary one launch number on a known exchange prefix. Use a new guarded
// SQLite instance each time. A solver assignment alone is not a replay.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClaimMismatch, replayExchange } from "./exchange-replay.mjs";
import { hash, requireThat, same, wireKey } from "./load.mjs";
import { comparisons, header, infer, certify, residue } from "./request-comparison-proof.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";

const bounds = {steps:prefixLimits.steps,elapsedMs:prefixLimits.elapsedMs,bytes:2<<20,sites:24,fields:24,
  pairs:4,divisors:8,replays:20,decisions:160,searchMs:3000,callMs:1200};
const stamp = ({digest,rows})=>hash(JSON.stringify([digest,rows]));
const wire = key=>key.split(".").slice(1).map(wireKey);
const read = (v,key)=>wire(key).reduce((a,k)=>a?.[k],v);
const label = s=>s.operation+"."+s.field.slice(5);

function numbers({input,request:a,write:b},run) {
  const {request,write,inputs,answer,anchor} = run ?? {};
  if (!request || !write || !answer || !inputs?.[0]?.init || !request.instanceId ||
      request.kind!==a.operation || write.kind!==b.operation || request.instanceId!==write.instanceId ||
      request.claimGen!==1 || write.claimGen!==1 || !(request.attemptId<write.attemptId) ||
      !(request.atMs<=write.atMs) || !same(answer,inputs[anchor]?.event) ||
      !answer.kind?.startsWith(request.kind+"::") || answer.attemptId!==request.attemptId || answer.claimGen!==1) return;
  const x = read(inputs[0].init,input), before = read(request.payload,a.field), after = read(write.payload,b.field);
  if ([x,before,after].every(Number.isSafeInteger)) return {x,before,after};
}

function agrees({delta,at,divisor,remainder},{x,before,after}) {
  const different = divisor ? residue(x,divisor)===remainder : at===undefined || x===at;
  const expected = different ? delta : 0;
  return BigInt(after)-BigInt(before)===BigInt(expected);
}

// Two distinct amounts must exercise a fixed relation. For a periodic
// exception, require it twice and also observe a matching pair.
function covered(rule,examples) {
  const varied = new Set(examples.map(e=>e.before)).size>1;
  if (rule.divisor===undefined && rule.at===undefined) return varied;
  return varied && examples.filter(e=>e.before!==e.after).length>=(rule.divisor ? 2 : 1) &&
    examples.some(e=>e.before===e.after);
}

async function confirm(job,rule,observed,divisors,attempt) {
  const {at,divisor:d,remainder:r} = rule;
  const values = d ? [r,r+d,r+1,r-1,r+2*d,r-d,r+d+1] : at!==undefined ? [at,at+1,at-1] :
    [1,2,0,-1,...divisors.flatMap(n=>[n,n-1])];
  const examples = [];
  for (const x of new Set([...values,observed.x,observed.x+1,observed.x-1])) {
    if (!Number.isSafeInteger(x)) continue;
    const run = await attempt(job,x);
    if (!run) continue;
    const sample = numbers(job.claim,run);
    if (!sample || sample.x!==x || !agrees(rule,sample))
      throw new ClaimMismatch("SQLite request pair disagrees with the computed difference");
    examples.push({...sample,run});
    if (covered(rule,examples)) return examples;
  }
  throw new Error("Missing guarded SQLite examples on this exchange");
}

export async function requestComparisons(plan,rows,p,out) {
  if (p.writerTrials || !plan.digest || plan.digest!==p.info.digest) return;
  const explored = {calls:0,replays:0,decisions:0,rejected:0,guarded:0};
  const deadline = performance.now()+bounds.searchMs;
  function ask(script) {
    const left = Math.floor(deadline-performance.now());
    requireThat(left>0,"Request comparison budget exhausted");
    explored.calls++;
    return solve(script,bounds,Math.min(left,bounds.callMs));
  }
  const results = [], gaps = new Set(), cache = new Map();
  const divisors = plan.constants.filter(n=>Number.isSafeInteger(n) && n>1 && n<=1_000_000).slice(0,bounds.divisors);
  async function attempt({row,seed,claim:{group,input}},x) {
    const key = JSON.stringify([group,input,x]);
    if (!cache.has(key)) {
      const inputs = structuredClone(seed.inputs);
      const path = wire(input), field = path.pop();
      const record = path.reduce((v,k)=>v[k],inputs[0].init);
      record[field] = x;
      const proposal = {inputs,attempt:seed.write.attemptId};
      cache.set(key,await replayExchange(p,{row},proposal,bounds,explored,gaps));
    }
    return cache.get(key);
  }

  for (const job of comparisons(plan,rows,bounds)) {
    if (results.length===bounds.pairs) { gaps.add("request pairs"); break; }
    const index = results.length, row = {...job.claim,status:"open"};
    results.push(row);
    try {
      const observed = numbers(row,job.seed);
      requireThat(observed,"Incomplete starting exchange");
      const query = header(plan,job);
      const rule = infer(query,observed,divisors,ask);
      // A new proof cannot erase a conflicting exchange already observed
      // on another path, even outside this handler's prefix search.
      for (const g of rows) if (g.request===row.request.operation && g.operation===row.write.operation) {
        for (const run of [g.example,...g.recordTraces??[],...g.pairs?.flatMap(p=>[p.before,p.after])??[]]) {
          const sample = numbers(row,run);
          if (sample && !agrees(rule,sample)) throw new ClaimMismatch("An earlier SQLite exchange refutes this rule");
        }
      }
      const examples = await confirm(job,rule,observed,divisors,attempt);
      const {script,expected} = certify(query,rule,examples,ask);
      const proof = {digest:hash(script),expected};
      if (out) {
        proof.file = "request-comparison-"+index+".smt2";
        writeFileSync(join(out,proof.file),script,{flag:"wx"});
      }
      Object.assign(row,{status:"proved",rule,examples,proof});
    } catch (error) {
      row.reason = error.message.slice(0,180);
      if (error instanceof ClaimMismatch) return {status:"disagreement",rows:results,error:row.reason};
    }
  }
  if (!results.length) return;
  const report = {status:"analyzed",digest:plan.digest,rows:results,explored,bounds,gaps:[...gaps],
    scope:"Whenever both operations queue in one fresh run on validated inputs, including retries. The difference is the write field minus the earlier field.",
    limits:"Selected numeric fields and one launch input. No claim that both requests must queue, concern the same item, should agree or reach a recipient."};
  report.evidence = stamp(report);
  return report;
}

function checked(row,group) {
  const {rule,proof,examples} = row;
  if (row.status!=="proved" || !proof?.digest || !examples?.length || !Number.isSafeInteger(rule?.delta) ||
      row.request.operation!==group?.request || row.write.operation!==group.operation ||
      !same(proof.expected,[...examples.map(()=>"sat"),"unsat"])) return false;
  if (rule.at!==undefined && !(Number.isSafeInteger(rule.at) && rule.divisor===undefined && rule.delta)) return false;
  if (rule.divisor!==undefined && !(Number.isSafeInteger(rule.divisor) && rule.divisor>1 &&
      Number.isSafeInteger(rule.remainder) && rule.remainder>=0 && rule.remainder<rule.divisor && rule.delta)) return false;
  return examples.every(({run,...sample})=>run?.answer?.kind===group.event &&
    same(numbers(row,run),sample) && agrees(rule,sample)) &&
    new Set(examples.map(e=>e.x)).size===examples.length && covered(rule,examples);
}

export function requestComparisonLines({current,currentInduction:p,currentExecutions:r,currentExchanges:x},{brief=false}={}) {
  const report = x?.requestComparisons;
  if (report?.status!=="analyzed" || current?.status!=="analyzed" || x.status!=="analyzed" || p?.status!=="proved" || r?.status!=="sampled" ||
      !report.digest || stamp(report)!==report.evidence || [x.program?.digest,p.digest,r.program?.digest].some(d=>d!==report.digest)) return [];
  const lines = [];
  for (const row of report.rows) {
    if (!checked(row,x.rows?.[row.group])) continue;
    const {input,request,write,rule:{delta,at,divisor,remainder},examples} = row;
    if (!delta) {
      if (!brief) lines.push("If both queue in one fresh run, "+label(request)+" = "+label(write)+".");
      continue;
    }
    const sample = examples.find(s=>s.before!==s.after);
    const amount = Math.abs(delta)+(delta>0?" higher":" lower");
    const condition = divisor ? input+" mod "+divisor+" = "+remainder : at!==undefined ? input+" = "+at : undefined;
    lines.push("SQLite · "+input+" = "+sample.x+" · "+label(request)+" = "+sample.before+", then "+label(write)+" = "+sample.after+".",
      "For every pair queued in one fresh run, the second amount is "+amount+(condition?
        " when "+condition+", otherwise equal.":"."));
    if (brief) break;
  }
  return lines;
}
