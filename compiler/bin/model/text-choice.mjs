// A finite vocabulary proposes explanations. The universal check starts
// over with the original scalar translation, including every input and
// every earlier value, and no observations or inferred invariants.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { and,numeric,or } from "./induction-logic.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { prefixLimits,solve } from "./source-prefix.mjs";
import { replayChoices } from "./text-choice-run.mjs";

const bounds = {...prefixLimits,steps:5,perGoal:3,groups:4,flags:3,numbers:3,limits:16,strings:24,
  probes:1024,stores:24};
const test = x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const not = x=>"(not "+x+")";
const equal = (x,y)=>"(= "+x+" "+y+")";

function* questions(plan,gaps) {
  if (plan.strings.length<2) return;
  const used = dependencies(plan.smt);
  let groups = 0;
  for (const h of plan.handlers) {
    const [r] = h.routes;
    if (!h.event || h.routes.length!==1 || r.when!=="true" || r.sends.length!==1) continue;
    const [s] = r.sends;
    if (!["write","read"].includes(s.kind) || s.when!=="true") continue;
    for (const [field,type] of Object.entries(s.shape)) {
      const term = s.fields[field];
      if (type!=="String" || !term || !field.startsWith("sent.") || field.includes("#")) continue;
      const inputs = used(h,[term]).filter(([k])=>/^input(?:\.|$)/.test(k) && !k.includes("#"));
      const flags = inputs.filter(([,t])=>t==="Bool").map(([k])=>k);
      const numbers = inputs.filter(([,t])=>numeric(t)).map(([k])=>k);
      if (!flags.length && !numbers.length) continue;
      if (++groups>bounds.groups) { gaps.add("text groups"); return; }
      const row = {state:h.from,event:h.event,operation:s.operation,line:s.line,field,status:"open",examples:[]};
      yield {h,row,term,flags,numbers};
    }
  }
}

function* conditions(plan,{h,flags,numbers}) {
  for (const flag of flags) yield {flag,keys:[],condition:h.vars[flag]};
  // Test one or two operands against the same upper bound. This also
  // finds a bound on the original inputs when a helper exchanges them.
  const limits = new Set(plan.constants.flatMap(n=>[n,n-1]).filter(n=>Number.isSafeInteger(n+1) && n>=0));
  requireThat(!numbers.length || limits.size<=bounds.limits,"Too many candidate bounds");
  for (const [i,key] of numbers.entries()) for (const keys of [[key],...numbers.slice(i+1).map(k=>[key,k])]) {
    for (const limit of limits) {
      const box = and(keys.map(k=>"(<= "+h.vars[k]+" "+limit+")"));
      yield {keys,limit,condition:box};
      for (const flag of flags) yield {flag,keys,limit,condition:or([h.vars[flag],box])};
    }
  }
}

function infer(plan,q,stats) {
  const {h,term,flags,numbers} = q;
  requireThat(!plan.gaps.length && h.sites.every(s=>s.safe && !s.text) &&
    plan.handlers.filter(g=>g.from===h.from && g.event===h.event).length===1,"Incomplete decision");
  requireThat(plan.strings.length<=bounds.strings && flags.length<=bounds.flags &&
    numbers.length<=bounds.numbers,"Too many literals or inputs");
  function check(tests) {
    requireThat((stats.probes+=tests.length)<=bounds.probes,"Text search limit reached");
    const answers = solve(plan.smt+"(assert "+h.domain+")\n"+tests.map(test).join(""),bounds).split("\n");
    requireThat(answers.length===tests.length && answers.every(x=>x==="sat" || x==="unsat"),
      "Incomplete text search");
    return answers;
  }
  const possible = check(plan.strings.map((_,i)=>equal(term,i)));
  const ids = plan.strings.flatMap((_,i)=>possible[i]==="sat" ? [i] : []);
  requireThat(ids.length===2,"Expected two possible literals");
  const tests = [...conditions(plan,q)].flatMap(c=>ids.map((yes,i)=>({...c,yes,no:ids[1-i]})));
  const results = check(tests.map(({condition,yes,no})=>not(equal(term,"(ite "+condition+" "+yes+" "+no+")"))));
  const matches = tests.filter((_,i)=>results[i]==="unsat");
  requireThat(matches.length===1,"No unique rule in the search");
  return matches[0];
}

function certify(plan,{h,row,term},rule,out,index) {
  const {flag,keys,limit,condition,yes,no} = rule;
  const yesText = plan.strings[yes], noText = plan.strings[no];
  const notes = "; "+row.state+" on "+row.event+" L"+row.line+" -> "+row.operation+"."+row.field.slice(5)+"\n"+
    Object.entries(h.vars).map(([k,v])=>"; "+v+" = "+k+"\n").join("")+
    [yes,no].map(i=>"; String "+i+" = "+JSON.stringify(plan.strings[i])+"\n").join("");
  // Successful decisions only. Keep even impossible inputs in the
  // exception search. No assumption that validators or guards succeed.
  const script = notes+plan.smt+"(assert "+h.domain+")\n"+
    test(and([condition,equal(term,yes)]))+test(and([not(condition),equal(term,no)]))+
    test("(distinct "+term+" (ite "+condition+" "+yes+" "+no+"))");
  const expected = ["sat","sat","unsat"];
  requireThat(same(solve(script,bounds).split("\n"),expected),"Unverified text formula");
  const proof = {digest:hash(script),build:plan.digest,expected};
  if (out) {
    proof.file = "text-choice-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  Object.assign(row,{flag,keys,limit,yes:yesText,no:noText,proof});
}

export async function textChoices(compiler,file,digest,out) {
  const gaps = new Set(), checks = [];
  const result = {status:"unverified",rows:[],bounds,explored:{probes:0,paths:0,satisfiable:0,assignments:0,stores:0},
    scope:"The listed request field when this handler commits. One unconditional request. A Boolean input, a common nonnegative upper bound on one or two integer inputs, or their disjunction.",
    limits:"Trusts the compiler, scalar translation and Z3. No assertion of successful evaluation, delivery, intent or unchanged values of other fields. SQLite examples require fresh executions with active guards and simulated adapters."};
  try {
    const plan = inductionPlan(compiler,file,digest);
    result.digest = plan.digest;
    for (const q of questions(plan,gaps)) {
      const index = result.rows.push(q.row)-1;
      try {
        certify(plan,q,infer(plan,q,result.explored),out,index);
        checks.push(q);
      } catch (e) { q.row.reason = e.message.slice(0,160); }
    }
    if (!result.rows.length) return;
    if (checks.length) await replayChoices(compiler,file,plan,checks,result,gaps);
    result.status = "analyzed";
  } catch (e) {
    result.status = e instanceof RequestMismatch ? "disagreement" : "unverified";
    result.error = e.message.slice(0,160);
    for (const row of result.rows) row.status="open";
  }
  return {...result,gaps:[...gaps]};
}

const name = key=>key.replace(/^input\./,"");
const text = value=>JSON.stringify(value);
function message(row) {
  const {state,event,operation,field,flag,keys,limit,yes,no} = row;
  const size = keys.length>1 ? "both "+keys.map(name).join(" and ")+" are at most "+limit :
    keys.length ? name(keys[0])+" ≤ "+limit : "";
  const test = [flag && name(flag)+" is true",size].filter(Boolean).join(" or ");
  return event+" in "+state+" · On commit, "+operation+"."+field.slice(5)+" is "+text(yes)+
    " if "+test+", otherwise "+text(no)+".";
}

export function textChoiceShort(result) {
  if (result?.status==="disagreement") return ["SQLite and the text choice check disagree. "+result.error];
  if (result?.status!=="analyzed") return [];
  const row = result.rows.find(r=>r.status==="proved");
  if (!row) return [];
  const {state,event,operation,field,flag,keys,limit,yes,no} = row;
  const bound = keys.length ? (keys.length===2 ? "both " : "")+keys.map(name).join(" and ")+" ≤ "+limit : "";
  const test = [flag && name(flag),bound].filter(Boolean).join(" or ");
  const head = state+" · "+event+" → "+operation+"."+field.slice(5);
  const rule = text(yes)+" if "+test+", else "+text(no)+".";
  // Keep both alternatives visible in the brief's 126-character lines.
  if (Math.max(head.length,rule.length)>126 || /\s\s/.test(rule)) return [];
  return head.length+rule.length<126 ? [head+" "+rule] : [head,rule];
}

export function textChoiceFull(result) {
  if (result?.status!=="analyzed") return textChoiceShort(result);
  return result.rows.filter(r=>r.status==="proved").flatMap(row=>[message(row),...row.examples.map(x=>{
    const fixed = Object.entries(x.fixed).map(([k,v])=>name(k)+"="+v).join(", ");
    return "  SQLite · "+(fixed ? "With "+fixed+", " : "")+name(x.key)+" "+x.before+" → "+x.after+
      " changed the field from "+text(x.from)+" to "+text(x.to)+".";
  })]);
}
