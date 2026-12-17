// Source constants suggest places to measure a ratio, never its value.
// Check every send in the handler by an independent remainder interval.
// A proof alone cannot establish even one reachable request.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and,numeric,or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { model } from "./solver-values.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals,solve } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {...prefixLimits,steps:6,groups:4,parts:24,probes:32,perGoal:3,assignments:24,stores:24};
const test = (goal,values="")=>"(push 1)\n(assert "+goal+")\n(check-sat)\n"+values+"(pop 1)\n";
const fields = shape=>Object.keys(shape).filter(k=>numeric(shape[k]) && !k.includes("#"));
const modes = ["floor","ceil","trunc","nearest-ties-up"];
const gcd = (a,b)=>b===0n ? a : gcd(b,a%b);

function* questions(plan,gaps) {
  if (!plan.smt.includes("(div ")) return;
  const used = dependencies(plan.smt);
  for (const h of plan.handlers) {
    const all = h.routes.flatMap(r=>r.sends.map(s=>({r,s})));
    for (const [operation,parts] of Map.groupBy(all,p=>p.s.operation)) {
      if (!["read","write"].includes(parts[0].s.kind)) continue;
      for (const field of fields(parts[0].s.shape)) {
        const terms = parts.map(({s})=>s.fields[field]);
        if (terms.some(t=>!t)) { gaps.add("missing "+operation+"."+field); continue; }
        const inputs = used(h,terms).filter(([,type])=>numeric(type));
        if (inputs.length!==1) continue;
        const [[input]] = inputs, x = h.vars[input];
        if (input.includes("#") || terms.every(t=>t===x)) continue;
        const lines = [...new Set(parts.map(({s})=>s.line))];
        const row = {state:h.from,event:h.event,operation,lines,input,field,status:"open"};
        yield {h,parts,row,x};
      }
    }
  }
}

// Keep even a second occurrence in the same decision. Do not assume a
// unique path, a guard passing, or success of an earlier calculation.
function header(plan,{h,parts,row,x}) {
  requireThat(!plan.gaps.length && parts.length<=bounds.parts && h.ambient && !h.ambient.bind && !h.ambient.cancel &&
    plan.handlers.filter(g=>g.from===h.from && g.event===h.event).length===1 &&
    parts.every(({s})=>numeric(s.shape[row.field]) && s.kind===parts[0].s.kind) &&
    h.sites.every(t=>t.safe && !t.text),"Unsupported rounding handler");
  const alternatives = parts.map(({r,s})=>and([r.when,s.when,"(= x0_1 "+s.fields[row.field]+")"]));
  return "; "+(h.from ? h.from+" on "+h.event : "init")+" -> "+row.operation+" L"+row.lines.join(",")+"\n"+
    "; x0_0 = "+row.input+", x0_1 = "+row.field+"\n"+plan.smt+
    "(define-fun x0_0 () Int "+x+")\n(declare-const x0_1 Int)\n"+
    "(assert "+and([h.domain,h.valid,or(alternatives)])+")\n";
}

function checks(script,goals) {
  const answers = solve(script+goals.map(g=>test(g)).join(""),bounds).split("\n");
  requireThat(answers.length===goals.length && answers.every(v=>v==="sat" || v==="unsat"),
    "Incomplete rounding checks");
  return answers;
}

// At a nonzero multiple of the true denominator, exact scaling gives
// the reduced numerator and denominator. Products also probe composed
// divisions. An unlucky model or a missing probe can only cost coverage.
function ratios(plan,script,gaps) {
  const ns = plan.constants.filter(n=>Number.isSafeInteger(n) && n>1);
  const small = ns.slice(0,6);
  const probes = [...new Set([...ns,...small.flatMap(n=>small.map(m=>n*m).filter(Number.isSafeInteger))])];
  if (probes.length>bounds.probes) gaps.add("rounding probes");
  const goals = probes.slice(0,bounds.probes).map(d=>"(= (mod x0_0 "+d+") 0)");
  if (!goals.length) return [];
  script += "(assert (and (distinct x0_0 0) (distinct x0_1 0)))\n";
  const active = checks(script,goals);
  const hits = goals.filter((_,i)=>active[i]==="sat");
  if (!hits.length) return [];
  const text = solve(script+hits.map(g=>test(g,"(get-value (x0_0 x0_1))\n")).join(""),bounds);
  const samples = text.split(/(?:^|\n)sat\n/).slice(1);
  requireThat(samples.length===hits.length,"Missing ratio examples");
  const variables = ["x","y"].map((field,i)=>({id:"x0_"+i,type:"number",field}));
  const found = new Map();
  for (const sample of samples) {
    const {x,y} = model({variables},sample.trim());
    const g = gcd(BigInt(Math.abs(x)),BigInt(Math.abs(y)));
    const n = Math.sign(x)*Number(BigInt(y)/g), d = Number(BigInt(Math.abs(x))/g);
    if (d>1 && n) found.set(n+"/"+d,{n,d});
  }
  return [...found.values()];
}

// For r = n*x - d*y, floor has 0 <= r < d. Ceiling has -d < r <= 0.
// The claim uses mathematical integers and never calls Gamma division.
const integer = n=>n<0 ? "(- "+(-n)+")" : String(n);
const remainder = ({n,d},x="x0_0",y="x0_1")=>"(- (* "+integer(n)+" "+x+") (* "+d+" "+y+"))";
function exception(rule) {
  const {d,mode} = rule;
  const lo = "(and (<= 0 r) (< r "+d+"))", hi = "(and (< (- "+d+") r) (<= r 0))";
  const law = mode==="floor" ? lo : mode==="ceil" ? hi : mode==="trunc" ?
    "(ite (>= (* "+integer(rule.n)+" x0_0) 0) "+lo+" "+hi+")" :
    "(and (<= (- "+d+") (* 2 r)) (< (* 2 r) "+d+"))";
  return "(let ((r "+remainder(rule)+")) (not "+law+"))";
}

function infer(plan,job,gaps) {
  const script = header(plan,job);
  const guesses = ratios(plan,script,gaps).flatMap(q=>modes.map(mode=>({...q,mode})));
  requireThat(guesses.length,"No nonzero fractional scale");
  const answers = checks(script,guesses.map(exception));
  const rules = guesses.filter((_,i)=>answers[i]==="unsat");
  const [rule] = rules;
  requireThat(rule && rules.every(r=>r.n===rule.n && r.d===rule.d),"No unambiguous rounded ratio");
  // One exact endpoint can make an ordinary offset look like scaling
  // on a finite range. Exercise two different nonzero multiples and a
  // genuine remainder. Parity is a witness filter only.
  const directions = rule.mode==="ceil" ? ["up"] : rule.mode==="floor" ? ["down"] : ["up","down"];
  const cases = ["odd","even",...directions];
  function condition(name,x,y) {
    const r = remainder(rule,x,y);
    if (name==="up" || name==="down") return "("+(name==="up" ? "<" : ">")+" "+r+" 0)";
    const parity = "(= (mod "+x+" (* 2 "+rule.d+")) "+(name==="odd" ? rule.d : 0)+")";
    return and(["(distinct "+x+" 0)","(= "+r+" 0)",parity]);
  }
  // Discard all ratio probes. Reproduce the complete claim and nonempty
  // rounding cases from raw routes alone, with no witness restriction.
  const proof = header(plan,job)+cases.map(name=>"; "+name+"\n"+test(condition(name,"x0_0","x0_1"))).join("")+
    "; Any exception to "+rule.mode+"? Expect unsat.\n"+test(exception(rule));
  const expected = [...cases.map(()=>"sat"),"unsat"];
  requireThat(solve(proof,bounds)===expected.join("\n"),"Failed to certify the rounding rule");
  return {rule,cases,condition,proof,expected};
}

function targets({h,parts,row,x},{rule,cases,condition}) {
  const safe = h.sites.map(t=>"(=> "+t.when+" "+t.safe+")");
  const goals = cases.map(target=>{
    const sends = parts.map(({r,s})=>and([r.when,s.when,condition(target,x,s.fields[row.field])]));
    return {h,target,goal:and([...safe,or(sends)])};
  });
  // Prefer adjacent inputs at a whole multiple. Keep unrestricted goals
  // for negative numbers, narrower types and different branch guards.
  const point = {odd:rule.d,even:2*rule.d,up:2*rule.d+1,down:2*rule.d+1};
  const preferred = goals.map(t=>({...t,goal:and([t.goal,"(= "+x+" "+point[t.target]+")"])}));
  return Number.isSafeInteger(point.up) ? [...preferred,...goals] : goals;
}

async function example(p,fresh,steps,row,{n,d,mode},gaps) {
  return scriptedRun(fresh,async run=>{
    const trace = [], expected = [];
    let frame;
    for (const s of steps) {
      requireThat((frame?.state.tag??null)===s.from,"Different rounding prefix");
      const input = inputsFor(p,s,frame,gaps).find(i=>valid(p,i));
      requireThat(input,"Invalid rounding input");
      const next = decision(p,frame,input);
      requireThat(next.steps.length===1 && !next.steps[0].deferred && !next.steps[0].ignored &&
        (s.to===undefined || next.frame?.state.tag===s.to),"Different rounding route");
      const start = expected.length, prior = frame && run.state();
      if (!same(prior,frame?.state)) throw new RequestMismatch("Stored state differs before rounding");
      trace.push({atMs:input.atMs,...await commitStep(run,{input,...next})});
      if (s!==steps.at(-1)) { checkCommands(run,expected,next); frame=next.frame; continue; }
      requireThat(!(await run.pumpAt(input.atMs)).length,"Another step intervened before dispatch");
      const sent = checkCommands(run,expected,next).slice(start).filter(c=>c.kind===row.operation);
      const x = observed({start:run.store.getContext("sample"),saved:prior?.value,
        input:trace.at(-1).event?.payload,init:trace[0].init},row.input);
      const samples = [];
      for (const request of sent) {
        const y = observed({sent:request.payload},row.field);
        if (![x,y].every(Number.isSafeInteger)) throw new RequestMismatch("Missing integer on SQLite replay");
        const a = BigInt(x)*BigInt(n), b = BigInt(d), q = a/b, r = a%b;
        const change = mode==="ceil" ? Number(r>0n) : mode==="floor" ? -Number(r<0n) :
          mode==="trunc" ? 0 : Number(2n*r>=b)-Number(2n*r< -b);
        if (BigInt(y)!==q+BigInt(change)) throw new RequestMismatch("SQLite request contradicts rounding rule");
        if (x!==0 && run.calls.some(c=>c.attemptId===request.attemptId)) {
          const exact = BigInt(x)/b%2n===0n ? "even" : "odd";
          const name = r===0n ? exact : b*BigInt(y)>a ? "up" : "down";
          samples.push({name,x,y,trace,request});
        }
      }
      return samples;
    }
  });
}

export async function roundLaws(compiler,file,digest,out) {
  const gaps = new Set(), rows = [];
  const explored = {stores:0};
  const report = {status:"analyzed",bounds,rows,explored,
    scope:"If a successful decision on validated inputs in this handler queues the request, the field obeys the formula. Guards may reject inputs.",
    limits:"Selected rational scales of one integer. Trusts the scalar projection and Z3. Fresh SQLite examples use simulated adapters. No guarantee of delivery or intended policy."};
  try {
    const plan = inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    let p,fresh;
    for (const job of questions(plan,gaps)) {
      if (rows.length>=bounds.groups) { gaps.add("rounding groups"); break; }
      const {row}=job, index=rows.length;
      rows.push(row);
      try {
        const claim = infer(plan,job,gaps);
        p ??= await enforcedProgram(compiler,file);
        requireThat(p.info.digest===plan.digest,"Program changed before rounding analysis");
        requireThat(!p.machine.local,"Local calls need a peer");
        fresh ??= await program(compiler,file,p);
        const examples = [], search = {explored:{assignments:0}}, omitted = new Set();
        for (const {steps,target} of proposals(plan,targets(job,claim),search,omitted,bounds)) {
          if (examples.some(e=>e.name===target)) continue;
          if (explored.stores>=bounds.stores) { gaps.add("rounding stores"); break; }
          explored.stores++;
          try {
            const found = await example(p,fresh,steps,row,claim.rule,gaps);
            const hit = found.find(e=>e.name===target);
            if (hit) examples.push(hit);
            if (examples.length===claim.cases.length) break;
          } catch (e) {
            if (e instanceof RequestMismatch) throw e;
            gaps.add(e.message.slice(0,120));
          }
        }
        if (examples.length!==claim.cases.length) for (const g of omitted) gaps.add(g);
        requireThat(examples.length===claim.cases.length,"Missing guarded SQLite rounding examples");
        const proof = {digest:hash(claim.proof),expected:claim.expected};
        if (out) {
          proof.file="round-"+index+".smt2";
          writeFileSync(join(out,proof.file),claim.proof,{flag:"wx"});
        }
        const {n:numerator,d:divisor,mode:rounding}=claim.rule;
        Object.assign(row,{status:"proved",numerator,divisor,rounding,proof,examples});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
    }
    if (!rows.length) return;
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,180);
    for (const row of rows) row.status="open";
  }
  return {...report,gaps:[...gaps]};
}

function message({state,event,operation,input,field,numerator:n,divisor:d,rounding:mode}) {
  const at = state ? event+" in "+state : "init";
  const fn = mode==="nearest-ties-up" ? "nearest" : mode;
  const note = mode==="ceil" ? " (round up)" : mode==="floor" ? " (round down)" :
    mode==="trunc" ? " (toward zero)" : fn==="nearest" && d%2===0 ? " (ties up)" : "";
  return "Proved · "+at+" · If queued, "+operation+field.slice(4)+" = "+fn+"("+(n===1?"":n+" × ")+input+" / "+d+")"+note+".";
}

export function roundShort(report) {
  if (report?.status==="disagreement") return ["SQLite and rounding analysis disagree. "+report.error];
  if (report?.status!=="analyzed") return [];
  const row = report.rows.find(r=>r.status==="proved");
  if (!row) return [];
  const text = message(row), sample = row.examples.find(e=>e.name==="up" || e.name==="down");
  const shown = text+" SQLite "+sample.x+" → "+sample.y+".";
  return [shown.length<=126 ? shown : text];
}

export function roundFull(report) {
  if (!report || report.status==="disagreement") return roundShort(report);
  if (report.status!=="analyzed") return ["Rounding check unavailable. "+report.error];
  return report.rows.filter(r=>r.status==="proved").flatMap(r=>[message(r),
    "  SQLite · "+r.examples.map(e=>e.x+" → "+e.y).join(", ")+"."]);
}
