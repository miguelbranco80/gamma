// A real exchange suggests a pair to compare. Check *all* occurrences
// of the two operations, including retries and other handler branches.
// They may be in different decisions, even invocations of the same
// handler. Only the selected immutable starting number must agree.
import { and, numeric, or } from "./induction-logic.mjs";
import { methodOf, requireThat, same, wireKey } from "./load.mjs";
import { dependencies } from "./numeric-thresholds.mjs";
import { model } from "./solver-values.mjs";
import { rename } from "./source-prefix.mjs";

const wire = k => k.split(".").slice(1).map(wireKey).join(".");
const plain = ([k,t]) => numeric(t) && !k.includes("#");
const integer = n => n<0 ? "(- "+(-n)+")" : String(n);
const test = goal => "(push 1)\n(assert "+goal+")\n(check-sat)\n(pop 1)\n";
const diff = "(- x2_2 x2_1)";
export const residue = (x,d) => Number((BigInt(x)%BigInt(d)+BigInt(d))%BigInt(d));

// Slicing only selects questions. A single missing projection on a
// different send keeps that field out of the search altogether.
function fields(operation,sites,used,starts,bounds) {
  if (!sites?.length || sites.length>bounds.sites || Object.keys(sites[0].s.shape).length>bounds.fields ||
      !sites.every(({s})=>s.operation===operation && ["read","write"].includes(s.kind) &&
        s.kind===sites[0].s.kind && same(s.shape,sites[0].s.shape))) return [];
  const shape = sites[0].s.shape;
  const unique = Map.groupBy(Object.keys(shape),wire);
  const result = [];
  for (const [field] of Object.entries(shape).filter(plain)) {
    if (unique.get(wire(field)).length!==1 || sites.some(({s})=>!s.fields[field])) continue;
    const inputs = sites.map(({h,s})=>used(h,[s.fields[field]]));
    const input = inputs[0][0]?.[0];
    if (!input || !starts.has(input) || !inputs.every(a=>a.length===1 && a[0][0]===input)) continue;
    const computed = sites.some(({h,s})=>s.fields[field]!==h.vars[input]);
    result.push({input,computed,sites,subject:{operation,field,lines:sites.map(({s})=>s.line)}});
  }
  return result;
}

export function* comparisons(plan,rows,bounds) {
  const unique = Map.groupBy(Object.keys(plan.context),wire);
  const starts = new Set(Object.entries(plan.context).filter(plain).map(([k])=>k)
    .filter(k=>k.startsWith("start.") && unique.get(wire(k)).length===1));
  if (!starts.size || plan.gaps.length || plan.smt.length*2>bounds.bytes) return;
  const all = plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends.map(s=>({h,r,s}))));
  const sites = Map.groupBy(all,x=>methodOf(x.s.operation));
  const seen = new Set(), cache = new Map();
  let used;
  function terms(op) {
    used ??= dependencies(plan.smt);
    if (!cache.has(op)) cache.set(op,fields(op,sites.get(op),used,starts,bounds));
    return cache.get(op);
  }
  for (const [group,row] of rows.entries()) {
    const seed = row.example ?? row.pairs?.[0]?.before;
    if (row.source!=="reply" || !seed?.request || row.request===row.operation) continue;
    const left = terms(row.request), right = terms(row.operation);
    for (const a of left) for (const b of right) {
      if (a.input!==b.input || !(a.computed || b.computed)) continue;
      const {input,subject:request} = a, write = b.subject;
      // A sole pair per input needs no field-name convention. With
      // several choices require the shared declared record coordinate.
      if ([left,right].some(side=>side.filter(s=>s.input===input).length>1) &&
          !row.recordChecks?.some(c=>"sent."+c.requestPath===request.field && "sent."+c.writePath===write.field)) continue;
      const key = JSON.stringify([request,write]);
      if (seen.has(key)) continue;
      seen.add(key);
      yield {a,b,seed,row,claim:{group,input,request,write}};
    }
  }
}

export function header(plan,{a,b,claim}) {
  const names = ["x2_0","x2_1","x2_2"];
  let script = "; Build "+plan.digest+"\n"+rename(plan.smt,0)+rename(plan.smt,1);
  for (const name of names) script += "(declare-const "+name+" Int)\n";
  script += "; x2_0 = "+claim.input+"\n";
  for (const [i,{sites,subject:{field,operation,lines}}] of [a,b].entries()) {
    const output = names[i+1];
    const choices = sites.map(({h,r,s})=>and([rename(and([h.domain,h.valid,r.when,s.when]),i),
      "(= x2_0 "+rename(h.vars[claim.input],i)+")","(= "+output+" "+rename(s.fields[field],i)+")"]));
    script += "; "+output+" = "+operation+"."+field.slice(5)+" L"+lines.join(",")+"\n(assert "+or(choices)+")\n";
  }
  return script;
}

function exception({delta,at,divisor,remainder}) {
  const condition = divisor ? "(= (mod x2_0 "+divisor+") "+remainder+")" :
    at!==undefined ? "(= x2_0 "+integer(at)+")" : undefined;
  const amount = condition ? "(ite "+condition+" "+integer(delta)+" 0)" : integer(delta);
  return "(distinct "+diff+" "+amount+")";
}

// One countermodel suffices to suggest the exceptional remainder for
// each candidate divisor. No loop over all values or all remainders.
export function infer(script,observed,divisors,solve) {
  const fixed = {delta:observed.after-observed.before};
  requireThat(Number.isSafeInteger(fixed.delta),"Difference outside the search range");
  const answer = solve(script+test(exception(fixed)));
  if (answer==="unsat") return fixed;
  requireThat(answer==="sat","Inconclusive difference check");
  let sample = observed;
  if (!fixed.delta) {
    const q = {variables:["x","before","after"].map((field,i)=>({field,id:"x2_"+i,type:"number"}))};
    const values = solve(script+"(assert (distinct x2_1 x2_2))\n(check-sat)\n(get-value (x2_0 x2_1 x2_2))\n");
    requireThat(values.startsWith("sat\n"),"Missing separating input");
    sample = model(q,values.slice(4).trim());
  }
  const delta = sample.after-sample.before;
  requireThat(Number.isSafeInteger(delta) && delta!==0,"No safe nonzero difference");
  const rules = [{delta,at:sample.x},...divisors.map(divisor=>({delta,divisor,remainder:residue(sample.x,divisor)}))];
  const answers = solve(script+rules.map(r=>test(exception(r))).join("")).split("\n");
  requireThat(answers.length===rules.length,"Incomplete request comparison");
  // On a narrow domain, a single exceptional input may fit a large
  // modulus too. Prefer the exact point, which needs no extrapolation.
  if (answers[0]==="unsat") return rules[0];
  const kept = rules.filter((_,i)=>answers[i]==="unsat");
  requireThat(kept.length===1,"No unique single-value or remainder rule");
  return kept[0];
}

export function certify(script,rule,examples,solve) {
  for (const {x,before,after} of examples)
    script += test(and([x,before,after].map((n,i)=>"(= x2_"+i+" "+integer(n)+")")));
  script += "; Can any pair violate this rule? Expect unsat.\n"+test(exception(rule));
  const expected = [...examples.map(()=>"sat"),"unsat"];
  requireThat(solve(script)===expected.join("\n"),"Could not certify request comparison");
  return {script,expected};
}
