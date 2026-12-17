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

const bounds = {...prefixLimits,steps:6,groups:4,parts:24,flags:2,probes:32,perGoal:3,assignments:24,stores:24};
const test = goal=>"(push 1)\n(assert "+goal+")\n(check-sat)\n(pop 1)\n";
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
        // A selector can be in a helper, or guard the send itself.
        const flags = used(h,[...terms,...parts.flatMap(({r,s})=>[r.when,s.when])])
          .filter(([k,t])=>t==="Bool" && !k.includes("#")).map(([k])=>k);
        yield {h,parts,row,x,flags};
      }
    }
  }
}

// Keep even a second occurrence in the same decision. Do not assume a
// unique path, a guard passing, or success of an earlier calculation.
function header(plan,{h,parts,row,x},prior="") {
  requireThat(!plan.gaps.length && parts.length<=bounds.parts && h.ambient && !h.ambient.bind && !h.ambient.cancel &&
    plan.handlers.filter(g=>g.from===h.from && g.event===h.event).length===1 &&
    parts.every(({s})=>numeric(s.shape[row.field]) && s.kind===parts[0].s.kind) &&
    h.sites.every(t=>t.safe && !t.text),"Unsupported rounding handler");
  const alternatives = parts.map(({r,s})=>and([r.when,s.when,"(= x0_1 "+s.fields[row.field]+")"]));
  return "; "+(h.from ? h.from+" on "+h.event : "init")+" -> "+row.operation+" L"+row.lines.join(",")+"\n"+
    "; x0_0 = "+row.input+", x0_1 = "+row.field+"\n"+plan.smt+prior+
    "(define-fun x0_0 () Int "+x+")\n(declare-const x0_1 Int)\n"+
    "(assert "+and([h.domain,h.valid,or(alternatives)])+")\n";
}

function checks(script,goals) {
  const answers = solve(script+goals.map(g=>test(g)).join(""),bounds).split("\n");
  requireThat(answers.length===goals.length && answers.every(v=>v==="sat" || v==="unsat"),
    "Incomplete rounding checks");
  return answers;
}

function models(script,queries) {
  const variables = ["x","y"].map((field,i)=>({id:"x0_"+i,type:"number",field}));
  const read = "(check-sat)\n(get-value (x0_0 x0_1))\n(pop 1)\n";
  const text = solve(script+queries.map(q=>"(push 1)\n"+q+"\n"+read).join(""),bounds);
  const samples = text.split(/(?:^|\n)sat\n/).slice(1);
  requireThat(samples.length===queries.length,"Missing ratio examples");
  return samples.map(s=>model({variables},s.trim()));
}

// At a nonzero multiple of the true denominator, exact scaling gives
// the reduced numerator and denominator. Products also probe composed
// divisions. An unlucky model or a missing probe can only cost coverage.
function ratios(plan,script,gaps) {
  const ns = plan.constants.filter(n=>Number.isSafeInteger(n) && n>1);
  const small = ns.slice(0,6);
  // A small denominator need not occur literally (e.g. two additions).
  const probes = [...new Set([...ns,...small.flatMap(n=>small.map(m=>n*m).filter(Number.isSafeInteger)),
    ...Array.from({length:11},(_,i)=>i+2)])];
  if (probes.length>bounds.probes) gaps.add("rounding probes");
  const goals = probes.slice(0,bounds.probes).map(d=>"(= (mod x0_0 "+d+") 0)");
  script += "(assert (and (distinct x0_0 0) (distinct x0_1 0)))\n";
  const active = checks(script,goals);
  const hits = goals.filter((_,i)=>active[i]==="sat");
  if (!hits.length) return [];
  const found = new Map();
  for (const {x,y} of models(script,hits.map(g=>"(assert "+g+")"))) {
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
const cutoff = rule=>rule.mode==="nearest-ties-up" ? Math.floor(rule.d/2) : rule.offset;
function exception(rule) {
  const {d,mode,offset} = rule;
  const lo = "(and (<= 0 r) (< r "+d+"))", hi = "(and (< (- "+d+") r) (<= r 0))";
  const law = offset ? "(<= "+integer(-offset)+" r "+(d-1-offset)+")" :
    mode==="floor" ? lo : mode==="ceil" ? hi : mode==="trunc" ?
    "(ite (>= (* "+integer(rule.n)+" x0_0) 0) "+lo+" "+hi+")" :
    "(and (<= (- "+d+") (* 2 r)) (< (* 2 r) "+d+"))";
  return "(let ((r "+remainder(rule)+")) (not "+law+"))";
}

// An interior shift a in floor((n*x+a)/d) changes which remainders
// round up. The minimum residual suggests -a. Optimization is only a
// guess. Require both endpoints and refute all exceptions from scratch.
function shifted(script,scales) {
  const possible = checks(script,scales.map(q=>"(>= (abs "+remainder(q)+") "+q.d+")"));
  const candidates = scales.filter((q,i)=>q.d>3 && possible[i]==="unsat");
  if (!candidates.length) return;
  const points = models(script,candidates.map(q=>"(minimize "+remainder(q)+")"));
  const guesses = candidates.flatMap(({n,d},i)=>{
    const {x,y} = points[i];
    const offset = Number(BigInt(d)*BigInt(y)-BigInt(n)*BigInt(x));
    return offset>0 && offset<d-1 ? [{n,d,mode:"floor",offset}] : [];
  });
  if (!guesses.length) return;
  const tests = guesses.map(rule=>{
    const {cases,condition} = arm(rule);
    return [exception(rule),...cases.map(name=>condition(name,"x0_0","x0_1"))];
  });
  const answers = checks(script,tests.flat());
  const rules = guesses.filter((_,i)=>{
    const [wrong,...examples] = answers.splice(0,tests[i].length);
    return wrong==="unsat" && examples.every(x=>x==="sat");
  });
  if (rules.length===1) return rules[0];
}

function fit(plan,script,gaps) {
  const scales = ratios(plan,script,gaps);
  if (!scales.length) return;
  const guesses = scales.flatMap(q=>modes.map(mode=>({...q,mode})));
  const answers = checks(script,guesses.map(exception));
  const rules = guesses.filter((_,i)=>answers[i]==="unsat");
  if (!rules.length) return shifted(script,scales);
  const [rule] = rules;
  if (rules.every(r=>r.n===rule.n && r.d===rule.d)) return rule;
}

function arm(rule,guard="true",value) {
  // One exact endpoint can make an ordinary offset look like scaling
  // on a finite range. Exercise two different nonzero multiples and a
  // genuine remainder. Parity is a witness filter only.
  const a = cutoff(rule);
  const directions = rule.mode==="ceil" ? ["up"] : rule.mode==="floor" && !a ? ["down"] : ["up","down"];
  const cases = ["odd","even",...directions];
  function condition(name,x,y) {
    const r = remainder(rule,x,y);
    if (name==="up" || name==="down") {
      if (a) return "(= "+r+" "+integer(name==="up" ? -a : rule.d-1-a)+")";
      return "("+(name==="up" ? "<" : ">")+" "+r+" 0)";
    }
    const parity = "(= (mod "+x+" (* 2 "+rule.d+")) "+(name==="odd" ? rule.d : 0)+")";
    return and(["(distinct "+x+" 0)","(= "+r+" 0)",parity]);
  }
  return {rule,guard,value,cases,condition};
}

function choose(plan,job,gaps) {
  const script = header(plan,job);
  const rule = fit(plan,script,gaps);
  if (rule) return {arms:[arm(rule)]};
  if (job.flags.length>bounds.flags) gaps.add("rounding flags");
  for (const flag of job.flags.slice(0,bounds.flags)) {
    const bit = job.h.vars[flag];
    const arms = [true,false].map(value=>{
      const guard = "(= "+bit+" "+value+")";
      const rule = fit(plan,script+"(assert "+guard+")\n",gaps);
      return rule && arm(rule,guard,value);
    });
    if (arms.every(Boolean) && !same(arms[0].rule,arms[1].rule)) return {arms,flag};
  }
  throw new Error("No unambiguous rounded ratio");
}

// Only name a previous reply when *every* route writing this state
// handles the same reply and copies the same scalar. A second writer,
// even a stay in the current state, can cost this optional explanation.
function origin(plan,{row}) {
  if (!/^saved(\.|$)/.test(row.input)) return;
  const writes = plan.handlers.flatMap(h=>h.routes.filter(r=>r.to===row.state).map(r=>({h,r})));
  const event = writes[0]?.h.event;
  if (!event?.includes("::") || writes.length>bounds.parts ||
      !writes.every(({h,r})=>h.event===event && r.updates[row.input])) return;
  const [{h,r}] = writes;
  const inputs = dependencies(plan.smt)(h,[r.updates[row.input]])
    .filter(([k,t])=>/^input(\.|$)/.test(k) && !k.includes("#") && numeric(t));
  if (inputs.length!==1) return;
  const [[field]] = inputs;
  if (!writes.every(({h})=>numeric(h.shape[field]) && h.vars[field])) return;
  const wrong = writes.map(({h,r})=>and([h.domain,h.valid,r.when,
    "(distinct "+r.updates[row.input]+" "+h.vars[field]+")"]));
  const check = "; Does any incoming "+event+" write "+row.input+" other than "+field+"?\n"+test(or(wrong));
  if (solve(plan.smt+check,bounds)==="unsat") return {source:{event,field},check};
}

function infer(plan,job,gaps) {
  const {arms,flag} = choose(plan,job,gaps);
  const prior = origin(plan,job);
  // Drop every search constraint. The final exception checks both
  // values of the selector, all paths and all sends in the handler.
  let proof = header(plan,job,prior?.check);
  const expected = prior ? ["unsat"] : [];
  if (flag) proof += "; "+job.h.vars[flag]+" = "+flag+"\n";
  for (const {cases,condition,guard,value} of arms) for (const name of cases) {
    proof += "; "+(flag ? flag+"="+value+" " : "")+name+"\n"+
      test(and([guard,condition(name,"x0_0","x0_1")]));
    expected.push("sat");
  }
  const [yes,no] = arms;
  const wrong = flag ? "(ite "+job.h.vars[flag]+" "+exception(yes.rule)+" "+exception(no.rule)+")" : exception(yes.rule);
  proof += "; Any exception to "+(flag ?? yes.rule.mode)+"? Expect unsat.\n"+test(wrong);
  expected.push("unsat");
  requireThat(solve(proof,bounds)===expected.join("\n"),"Failed to certify the rounding rule");
  return {arms,flag,source:prior?.source,proof,expected};
}

function targets({h,parts,row,x},{rule,cases,condition,guard}) {
  const safe = h.sites.map(t=>"(=> "+t.when+" "+t.safe+")");
  const goals = cases.map(target=>{
    const sends = parts.map(({r,s})=>and([r.when,s.when,condition(target,x,s.fields[row.field])]));
    return {h,target,goal:and([guard,...safe,or(sends)])};
  });
  // Prefer adjacent inputs at a whole multiple. Keep unrestricted goals
  // for negative numbers, narrower types and different branch guards.
  const a = cutoff(rule), boundary = 2*rule.d+(a ? rule.d-a : 1);
  const point = {odd:rule.d,even:2*rule.d,up:boundary,down:boundary-Number(!!a)};
  const preferred = goals.map(t=>({...t,goal:and([t.goal,"(= "+x+" "+point[t.target]+")"])}));
  return Number.isSafeInteger(point.up) ? [...preferred,...goals] : goals;
}

async function example(p,fresh,steps,row,{flag,source},{rule,value},gaps) {
  const {n,d,mode,offset=0} = rule;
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
      const vars = {start:run.store.getContext("sample"),saved:prior?.value,
        input:trace.at(-1).event?.payload,init:trace[0].init};
      const x = observed(vars,row.input);
      if (flag && observed(vars,flag)!==value) throw new RequestMismatch("Different rounding selector on replay");
      if (source) {
        const reply = trace.slice(0,-1).findLast(s=>s.event?.kind===source.event)?.event;
        if (!reply || observed({input:reply.payload},source.field)!==x)
          throw new RequestMismatch("Saved rounding input differs from its reply");
      }
      const samples = [];
      for (const request of sent) {
        const y = observed({sent:request.payload},row.field);
        if (![x,y].every(Number.isSafeInteger)) throw new RequestMismatch("Missing integer on SQLite replay");
        const a = BigInt(x)*BigInt(n), b = BigInt(d), shifted = a+BigInt(offset);
        const q = shifted/b, r = shifted%b;
        const change = mode==="ceil" ? Number(r>0n) : mode==="floor" ? -Number(r<0n) :
          mode==="trunc" ? 0 : Number(2n*r>=b)-Number(2n*r< -b);
        if (BigInt(y)!==q+BigInt(change)) throw new RequestMismatch("SQLite request contradicts rounding rule");
        if (x!==0 && run.calls.some(c=>c.attemptId===request.attemptId)) {
          const exact = BigInt(x)/b%2n===0n ? "even" : "odd";
          const residual = a-b*BigInt(y), edge = cutoff(rule);
          if (edge && residual!==0n && residual!==-BigInt(edge) && residual!==b-1n-BigInt(edge)) continue;
          const name = residual===0n ? exact : residual<0n ? "up" : "down";
          samples.push({name,x,y,trace,request});
        }
      }
      return samples;
    }
  });
}

async function replay(plan,p,fresh,job,claim,arm,explored,gaps) {
  const examples = [], search = {explored:{assignments:0}}, omitted = new Set();
  for (const {steps,target} of proposals(plan,targets(job,arm),search,omitted,bounds)) {
    if (examples.some(e=>e.name===target)) continue;
    if (explored.stores>=bounds.stores) { gaps.add("rounding stores"); break; }
    explored.stores++;
    try {
      const found = await example(p,fresh,steps,job.row,claim,arm,gaps);
      const hit = found.find(e=>e.name===target);
      if (hit) examples.push(hit);
      if (examples.length===arm.cases.length) break;
    } catch (e) {
      if (e instanceof RequestMismatch) throw e;
      gaps.add(e.message.slice(0,120));
    }
  }
  if (examples.length!==arm.cases.length) for (const g of omitted) gaps.add(g);
  requireThat(examples.length===arm.cases.length,"Missing guarded SQLite rounding examples");
  const {n:numerator,d:divisor,mode:rounding,offset} = arm.rule;
  const result = {numerator,divisor,rounding,examples};
  if (offset) result.offset = offset;
  if (claim.flag) result.value = arm.value;
  return result;
}

export async function roundLaws(compiler,file,digest,out) {
  const gaps = new Set(), rows = [];
  const explored = {stores:0};
  const report = {status:"analyzed",bounds,rows,explored,
    scope:"If a successful decision on validated inputs in this handler queues the request, the field obeys the formula. Guards may reject inputs.",
    limits:"Selected rational scales of one integer with an optional Boolean selector. Saved input sources concern fresh starts only. Trusts the scalar projection and Z3. Fresh SQLite examples use simulated adapters. No guarantee of delivery or intended policy."};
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
        const cases = [];
        for (const arm of claim.arms) {
          cases.push(await replay(plan,p,fresh,job,claim,arm,explored,gaps));
        }
        const proof = {digest:hash(claim.proof),expected:claim.expected};
        if (out) {
          proof.file="round-"+index+".smt2";
          writeFileSync(join(out,proof.file),claim.proof,{flag:"wx"});
        }
        if (claim.source) row.source = claim.source;
        Object.assign(row,{status:"proved",proof},claim.flag ? {flag:claim.flag,cases} : cases[0]);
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

function formula(input,{numerator:n,divisor:d,rounding:mode,offset},compact=false) {
  const nearest = mode==="nearest-ties-up";
  const a = nearest && compact ? Math.floor(d/2) : offset;
  const fn = nearest ? (compact ? "floor" : "nearest") : mode;
  const note = compact || offset ? "" : mode==="ceil" ? " (round up)" : mode==="floor" ? " (round down)" :
    mode==="trunc" ? " (toward zero)" : nearest && d%2===0 ? " (ties up)" : "";
  const x = (n===1?"":n+" × ")+input;
  return fn+"("+(a ? "("+x+" + "+a+")" : x)+" / "+d+")"+note;
}

function message(row) {
  const {state,event,operation,input,field,flag,cases} = row;
  const at = state ? event+" in "+state : "init";
  const rule = flag ? formula(input,cases[0],true)+" if "+flag+", else "+formula(input,cases[1],true) :
    formula(input,row);
  return "Proved · "+at+" · If queued, "+operation+field.slice(4)+" = "+rule+".";
}

export function roundShort(report) {
  if (report?.status==="disagreement") return ["SQLite and rounding analysis disagree. "+report.error];
  if (report?.status!=="analyzed") return [];
  const row = report.rows.find(r=>r.status==="proved");
  if (!row) return [];
  const text = message(row);
  if (row.flag) {
    if (!row.source || text.length>126) return [text];
    const at = row.state ? " in "+row.state : "";
    const source = "Fresh runs · "+row.input+at+" = last handled "+row.source.event+row.source.field.slice(5)+".";
    const notes = [];
    if (text.includes("ceil(")) notes.push("ceil rounds up.");
    if (text.includes("floor(")) notes.push("floor rounds down.");
    const explained = [source,...notes].join(" ");
    return source.length>126 ? [text] : [text,explained.length<=126 ? explained : source];
  }
  const sample = row.examples.find(e=>e.name==="up" || e.name==="down");
  const shown = text+" SQLite "+sample.x+" → "+sample.y+".";
  return [shown.length<=126 ? shown : text];
}

export function roundFull(report) {
  if (!report || report.status==="disagreement") return roundShort(report);
  if (report.status!=="analyzed") return ["Rounding check unavailable. "+report.error];
  return report.rows.filter(r=>r.status==="proved").flatMap(row=>{
    const lines = [message(row)];
    if (row.source) lines.push("  On fresh starts, "+row.input+" = last handled "+
      row.source.event+row.source.field.slice(5)+" before this decision.");
    for (const c of row.cases ?? [row]) {
      const label = row.flag ? row.flag+" = "+c.value+" · "+formula(row.input,c)+" · " : "";
      lines.push("  "+label+"SQLite · "+c.examples.map(e=>e.x+" → "+e.y).join(", ")+".");
    }
    return lines;
  });
}
