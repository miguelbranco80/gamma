// A multiple seen on an outgoing request only suggests a factor. Prove
// divisibility separately for every transition into the selected states.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError} from "../../../runtime/src/index.ts";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {and,or,numeric} from "./induction-logic.mjs";
import {inductionPlan,relationCertificate} from "./induction.mjs";
import {checkedAlignedIntervals,checkedIntervalContrasts} from "./interval-contrast.mjs";
import {bounds} from "./interval-contrast-proof.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault,substitute,valid} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

const MAX=Number.MAX_SAFE_INTEGER;
const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const saved=(row,run)=>observed({saved:run.states.at(-1).value},row.field);
const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));

// The first multiple at or above a = a + ((-a) mod d), also for a<0.
// Use Euclidean mod on mathematical integers. The independent predicate
// reads the original strictness and the actual scalar type directly.
function theorem({factor,lower,upper,type}) {
  const min=type==="Nat"?"0":"(- "+MAX+")";
  const left=lower.op===">"?"(+ l 1)":"l", right=upper.op==="<"?"(- u 1)":"u";
  return "(define-fun low ((l Int)) Int (ite (< "+left+" "+min+") "+min+" "+left+"))\n"+
    "(define-fun high ((u Int)) Int (ite (> "+right+" "+MAX+") "+MAX+" "+right+"))\n"+
    "(define-fun first ((l Int)) Int (+ (low l) (mod (- (low l)) "+factor+")))\n"+
    "(define-fun room ((l Int) (u Int)) Bool (<= (first l) (high u)))\n"+
    "(define-fun eligible ((l Int) (u Int) (y Int)) Bool (and (<= "+min+" y "+MAX+") "+
      "("+lower.op+" y l) ("+upper.op+" y u) (= (mod y "+factor+") 0)))\n"+
    "(declare-const l Int)\n(declare-const u Int)\n(declare-const y Int)\n"+
    "; Can room hold without a concrete eligible integer? Expect unsat.\n"+
    test("(and (room l u) (not (eligible l u (first l))))")+
    "; Can any eligible integer escape that test or precede the first? Expect unsat.\n"+
    test("(and (eligible l u y) (or (not (room l u)) (< y (first l))))");
}

function proveMultiples(plan,row) {
  const {lower,upper,type}=row;
  requireThat([">",">="].includes(lower.op) && ["<","<="].includes(upper.op) &&
    lower.key!==upper.key && numeric(plan.context[lower.key]) && numeric(plan.context[upper.key]) &&
    row.states.some(s=>s.tag===row.tag && s.field===row.field),"Missing interval endpoints or field");
  const states=new Map(plan.states.map(s=>[s.tag,{...s,facts:[],fields:[]}]));
  for (const {tag,field} of row.states) {
    const s=states.get(tag);
    requireThat(s.shape[field]===type && numeric(type),"Mixed or missing saved types");
    s.fields.push(field);
    s.facts.push({a:"eligible:"+field,op:"==",b:true});
  }
  const any=[], ordered=[];
  const steps=plan.handlers.flatMap(h=>h.routes.map(r=>{
    const lo=h.vars[lower.key], hi=h.vars[upper.key], guard=and([h.domain,r.when]);
    requireThat(lo && hi,"Missing durable endpoints");
    if (h.from===null && !states.get(r.to).terminal) {
      const no=and([guard,"(not (room "+lo+" "+hi+"))"]);
      any.push(no);
      ordered.push(and([no,"(<= (low "+lo+") (high "+hi+"))"]));
    }
    function decorate(vars,tag) {
      const out={...vars};
      for (const field of states.get(tag)?.fields??[]) {
        requireThat(vars[field],"Missing interval value");
        out["eligible:"+field]="(eligible "+lo+" "+hi+" "+vars[field]+")";
      }
      return out;
    }
    return {h,r,guard,pre:decorate(h.vars,h.from),post:decorate(r.updates,r.to)};
  }));
  const header="; Multiples for "+plan.digest+"\n; "+JSON.stringify(row)+"\n"+plan.smt+theorem(row)+
    "; Any nonterminal start without an eligible integer?\n"+test(or(any))+
    "; Even when the interval has at least one typed integer?\n"+test(or(ordered));
  const script=relationCertificate({header,states,steps,rules:[],operations:[]});
  const expected=solve(script,bounds).split("\n");
  requireThat(expected.length===6 && expected.every(x=>x==="sat" || x==="unsat") &&
    same(expected.slice(0,2),["unsat","unsat"]) && expected[4]==="sat" &&
    !(expected[2]==="unsat" && expected[3]==="sat"),"Incomplete multiple proof");
  if (expected[5]==="sat") return;
  return {script,proof:{digest:hash(script),expected}};
}

// Independent signed-integer oracle. An absent first value means the
// interval has integers, but none divisible by this factor.
export function multiples(row,input) {
  const value=edge=>BigInt(observed({start:input.init},edge.key));
  const d=BigInt(row.factor), l=value(row.lower)+BigInt(row.lower.op===">"),
    h=value(row.upper)-BigInt(row.upper.op==="<");
  const lo=row.type==="Nat" && l<0n?0n:l;
  if (lo>h) return;
  const rem=lo%d, first=lo+(rem===0n ? 0n : rem<0n ? -rem : d-rem);
  return {low:Number(lo),high:Number(h),...first<=h && {first:Number(first)}};
}

function* changes(row,input,x) {
  const d=row.factor, a=Number(row.lower.op===">"), b=Number(row.upper.op==="<");
  const value=edge=>observed({start:input.init},edge.key);
  // Tighten either end by one. Keep at least one integer in the new interval.
  const narrow=(low,high)=>({...input,init:substitute(input.init,
    {[row.lower.key]:low,[row.upper.key]:high},["start"])});
  for (const lo of new Set([value(row.lower),x-d+1-a,x-d+1,x-1-a])) {
    if ([lo,x+b,x+b-1].every(Number.isSafeInteger))
      yield [row.upper.key,narrow(lo,x+b),narrow(lo,x+b-1)];
  }
  for (const hi of new Set([value(row.upper),x+d-1+b,x+d-1,x+1+b])) {
    if ([hi,x-a,x-a+1].every(Number.isSafeInteger))
      yield [row.lower.key,narrow(x-a,hi),narrow(x-a+1,hi)];
  }
}

function path(p,input,seed,explored) {
  const inputs=structuredClone([input,...seed.inputs.slice(1)]), steps=[];
  for (const [i,current] of inputs.entries()) {
    if (steps.at(-1)?.observation.done || !valid(p,current)) return;
    requireThat(explored.decisions<bounds.decisions,"Decision limit");
    explored.decisions++;
    let step;
    try { step=decideEarly(p,steps.at(-1)?.frame,current); }
    catch (err) {
      if (fault(err) || err instanceof ContractError) return;
      throw err;
    }
    if (step?.steps.length!==1 || step.steps[0].ignored || step.steps[0].deferred ||
        step.frame.deferred.length || step.observation.emits.length || step.queued[0].some(c=>!c.readonly) ||
        (i<inputs.length-1 && step.frame.state.tag!==seed.states[i].tag)) return;
    steps.push(step);
  }
  return steps;
}

function* proposals(p,row,seed,explored) {
  const first=seed.inputs[0], x=saved(row,seed);
  for (const [key,inside,outside] of changes(row,first,x)) {
    const empty=multiples(row,outside);
    if (!empty || empty.first!==undefined) continue;
    const blocked=path(p,outside,seed,explored);
    if (!blocked) continue;
    const reached=path(p,inside,seed,explored);
    if (reached?.at(-1).frame.state.tag===row.tag) yield {key,reached,blocked};
  }
  const reached=path(p,first,seed,explored);
  if (reached?.at(-1).frame.state.tag===row.tag) yield {reached};
}

function availability(row) {
  const [, ,any,ordered]=row.proof.expected;
  return any==="unsat"?"all":ordered==="unsat"?"ordered":row.blocked?"example":"open";
}

function audit(row) {
  const {reached,blocked,key,factor,tag,states}=row;
  const {expected}=row.proof;
  check(row.proof.digest && ["sat","unsat"].includes(expected[2]) && ["sat","unsat"].includes(expected[3]) &&
    same(expected,["unsat","unsat",expected[2],expected[3],"sat","unsat"]) &&
    row.availability===availability(row) && (!blocked || row.availability==="example"),
    "Changed multiple proof or classification");
  check(reached.states.at(-1).tag===tag && reached.inputs.length>1 &&
    reached.bounds.first!==undefined && saved(row,reached)!==0,"Missing nonzero multiple example");
  for (const run of [reached,blocked].filter(Boolean)) {
    const interval=multiples(row,run.inputs[0]);
    check(same(interval,run.bounds) && interval,"Missing interval with ordinary integers");
    for (const state of run.states) for (const f of states) if (f.tag===state.tag) {
      const y=observed({saved:state.value},f.field);
      check(Number.isSafeInteger(y) && interval.first<=y && y<=interval.high &&
        BigInt(y)%BigInt(factor)===0n,"SQLite refutes saved divisibility");
    }
  }
  if (!blocked) return;
  const [a,...first]=reached.inputs, [b,...second]=blocked.inputs;
  const replacement=observed({start:b.init},key);
  check(row.proof.expected[3]==="sat" && blocked.bounds.first===undefined && blocked.states.at(-1).tag!==tag &&
    same({...a,init:substitute(a.init,{[key]:replacement},["start"])},b) && same(first,second) &&
    reached.states.slice(0,-1).every((s,i)=>s.tag===blocked.states[i].tag),
    "Empty multiple example disagrees with the proof or start");
}

async function confirm(p,fresh,row,seed,explored) {
  async function replay(path) {
    requireThat(explored.stores<bounds.stores,"Store limit");
    explored.stores++;
    const {commits,calls}=await replayEarly(fresh,path,undefined,{startMs:path[0].input.atMs});
    const inputs=commits.map(c=>c.input);
    return {inputs,calls,states:commits.map(c=>c.state),bounds:multiples(row,inputs[0])};
  }
  for (const {key,reached,blocked} of proposals(p,row,seed,explored)) {
    const result={...row,reached:await replay(reached),...blocked && {key,blocked:await replay(blocked)}};
    result.availability=availability(result);
    audit(result);
    return result;
  }
}

// Arithmetic constants and old request facts suggest divisors only.
// Do not infer a multiple from mere coincidence in one stored number.
function candidates(e,plan) {
  const limits=e.currentInduction?.requestLimits;
  const known=limits?.status==="proved"?limits.rows.flatMap(r=>r.facts.filter(f=>f.op==="multipleOf").map(f=>f.factor)):[];
  const products=[...plan.smt.matchAll(/\(\* (\w+) (\w+)\)/g)].flatMap(([,a,b])=>[Number(a),Number(b)]);
  return [...new Set([...known,...products])].filter(n=>Number.isSafeInteger(n) && n>1).sort((a,b)=>b-a);
}

export async function intervalMultiples(compiler,file,digest,e,out) {
  const base=e?.intervalContrast;
  const pairs=[...checkedIntervalContrasts(base,digest),...checkedAlignedIntervals(base,digest)];
  if (!pairs.length) return;
  const rows=[], gaps=new Set(), explored={checks:0,decisions:0,stores:0};
  const report={digest,bounds,explored,rows,
    scope:"Fresh starts and successful decisions. The first eligible scalar is the first multiple in the interval for the plain integer type. Eligibility uses only the listed bounds, base type and divisibility.",
    limits:"No guarantee of validation or reaching a state. Only selected factors with a nonzero example. Other constraints may still prevent progress. Trusts scalar lowering, Z3 and runtime. Simulated replies."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    requireThat(!plan.gaps.length,"Incomplete multiple projection");
    let p,fresh;
    for (const pair of pairs) {
      const {lower,upper,states,field,reached:seed}=pair;
      const tag=seed.states.at(-1).tag, type=plan.states.find(s=>s.tag===tag)?.shape[field];
      const x=saved(pair,seed);
      if (!Number.isSafeInteger(x) || !x) {gaps.add("No nonzero sample");continue;}
      for (const factor of candidates(e,plan)) {
        if (explored.checks===bounds.pairs) {gaps.add("Factor budget");break;}
        explored.checks++;
        const row={lower,upper,states,field,tag,type,factor};
        const certificate=proveMultiples(plan,row);
        if (!certificate) {gaps.add("Discarded an unproved divisor");continue;}
        p??=await enforcedProgram(compiler,file);
        requireThat(p.info.digest===digest && !p.machine.local,"Changed multiple build");
        fresh??=await enforcedProgram(compiler,file,p);
        row.proof=certificate.proof;
        const result=await confirm(p,fresh,row,seed,explored);
        if (!result) {gaps.add("No fresh multiple example");continue;}
        if (out) {
          row.proof.file="interval-multiples-"+(rows.length+1)+".smt2";
          writeFileSync(join(out,row.proof.file),certificate.script,{flag:"wx"});
        }
        rows.push(result);
        break;
      }
    }
    if (!explored.checks && !gaps.size) return;
    report.gaps=[...gaps];
    report.status=rows.length?"analyzed":"open";
    report.evidence=stamp(report);
  } catch (err) {
    report.status=err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedMultiples(report,digest) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    for (const r of report.rows) audit(r);
    return report.rows;
  } catch {return [];}
}

export function intervalMultipleLines(report,digest) {
  return checkedMultiples(report,digest).flatMap(r=>{
    const {tag,field,factor,lower,upper,blocked,reached}=r;
    const name=key=>key.slice("start.".length);
    const value=(run,key)=>observed({start:run.inputs[0].init},key);
    const lead=tag+" requires a multiple of "+factor+" in "+field+". ";
    if (blocked) {
      const args=[lower,upper].map(({key})=>name(key)+" = "+value(blocked,key)).join(" and ");
      const {low,high}=blocked.bounds;
      const range=low===high?"the single allowed value "+low:low+" through "+high;
      return [lead+"SQLite entered "+blocked.states[0].tag+" with "+args+
        ". No multiple fits "+range+". Changing only "+name(r.key)+
        " to "+value(reached,r.key)+" reached "+tag+" with the same later inputs."];
    }
    if (r.availability==="open") return [];
    const interval=name(lower.key)+(lower.op===">"?" < ":" ≤ ")+field+(upper.op==="<"?" < ":" ≤ ")+name(upper.key);
    const subject=r.availability==="ordered"?"Whenever these bounds admit an integer of type "+r.type+
      " at a nonterminal start, they":"At every nonterminal start, these bounds";
    return [lead+interval+". "+subject+" admit such a multiple. Other checks can still prevent entry."];
  });
}
