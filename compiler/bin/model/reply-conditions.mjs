// Recover simple, readable reasons for each destination. These are
// proposals only. The final table query checks all routes independently.
import { and, holds, numeric, or, tagSlot } from "./induction-logic.mjs";
import {decisionFormulas} from "./decision-formula.mjs";
import {matchesRule,ruleTerm} from "./decision-rule.mjs";
import { observed } from "./invariant-samples.mjs";
import { requireThat } from "./load.mjs";

const no = x=>"(not "+x+")";
const inverse = {"==":"!=","!=":"==","<":">=",">":"<="};
const kind = t=>numeric(t) ? "number" : t;
const direct = k=>/^(input|start|saved)(\.|$)|^now$/.test(k) &&
  (!k.includes("#") || (tagSlot(k) && k.indexOf("#")===k.lastIndexOf("#")));

// Equality across fields also handles a whole record by checking its
// components. String atoms have file-local ordinals. Never order them.
function* vocabulary(plan,fields) {
  const text=[...plan.strings].sort((a,b)=>a.length-b.length).slice(0,5);
  const numbers=plan.constants.filter(Number.isSafeInteger).slice(0,12);
  for (const [left,t] of fields) {
    const type=kind(t);
    if (t==="Bool") yield {left,type,op:"==",literal:true};
    for (const [right,u] of fields) {
      if (left>=right || type!==kind(u)) continue;
      yield {left,type,op:"==",right};
      if (["number","Instant","Duration"].includes(type)) {
        yield {left,type,op:"<",right};
        yield {left,type,op:">",right};
      }
    }
    if (t==="String") for (const literal of text) yield {left,type,op:"==",literal};
    if (numeric(t)) for (const literal of numbers)
      for (const op of ["==","<",">"]) yield {left,type,op,literal};
  }
}

function predicate(h,{left:a,op,right,literal,type},strings) {
  if (right===undefined && type==="Bool") return op==="==" ? h.vars[a] : no(h.vars[a]);
  let b=right ?? literal;
  if (right===undefined && type==="String") {
    b=strings.indexOf(literal);
    requireThat(b>=0,"Unknown reply literal");
  }
  return holds(h.vars,{a,op,b});
}

function formula(condition,atom,and,or,no) {
  const all=xs=>and(xs.map(atom));
  return condition.all ? all(condition.all) : no(or(condition.otherwise.map(all)));
}

export function conditionTerm(h,condition,strings) {
  if (condition.rule) return ruleTerm(h,condition.rule,strings);
  return formula(condition,a=>predicate(h,a,strings),and,or,no);
}

export function matchesCondition(condition,vars) {
  if (condition.rule) return matchesRule(condition.rule,vars);
  // Evaluate the actual strings, clocks and fields before this decision.
  // Missing fields cannot satisfy a negated test or the default case.
  let complete=true;
  const test=({left,op,right,literal,type})=>{
    const a=observed(vars,left), b=right===undefined ? literal : observed(vars,right);
    const valid=x=>type==="String" ? typeof x==="string" : type==="Bool" ?
      typeof x==="boolean" : Number.isSafeInteger(x);
    if (!valid(a) || !valid(b)) complete=false;
    return {"==":a===b,"!=":a!==b,"<":a<b,">":a>b,"<=":a<=b,">=":a>=b}[op];
  };
  return formula(condition,test,xs=>xs.every(Boolean),xs=>xs.some(Boolean),x=>!x) && complete;
}

const priority = a=>a.op==="==" ? 0 : a.op==="!=" ? 3 : 1;
// Prefer equalities and field comparisons, then the tightest bound.
function sort(a,b) {
  const first=priority(a)-priority(b) || Number(!a.right)-Number(!b.right) ||
    a.left.localeCompare(b.left,"en");
  if (first) return first;
  // Sort strict and inclusive bounds together. Otherwise a weak > 3
  // can survive immediately before a stronger >= 60 on the same value.
  if (a.type==="number" && !a.right && a.op[0]===b.op[0] && a.literal!==b.literal)
    return (a.literal-b.literal)*(a.op[0]===">" ? -1 : 1);
  return a.op.localeCompare(b.op,"en");
}

// Keep conditions true for every way of reaching this destination. A
// condition is redundant if it follows from the preceding conditions.
// Requiring the default case to cover just one remaining destination
// avoids guessing a disjunction for every possible mismatch.
export function conditionalParts(plan,h,used,check) {
  const fields=used.filter(([k,t])=>direct(k) && ["Bool","String","number","Duration","Instant"].includes(kind(t)));
  if (!fields.length || fields.length>16 || used.some(([k])=>k.includes(".#Some")))
    return decisionFormulas(plan,h,check);
  const tests=[...vocabulary(plan,fields)];
  const byTarget=Map.groupBy(h.routes,r=>r.to);
  if (!tests.length || tests.length>192 || tests.length*byTarget.size>640) return decisionFormulas(plan,h,check);
  const term=a=>predicate(h,a,plan.strings);
  const groups=[...byTarget].map(([to,rs])=>({to,route:or(rs.map(r=>r.when))}));
  const proposals=check(groups.flatMap(({route})=>[route,...tests.flatMap(t=>
    [and([route,no(term(t))]),and([route,term(t)])])]));
  for (const g of groups) {
    g.live=proposals.shift();
    g.tests=[];
    for (const test of tests) {
      const [negative,positive]=proposals.splice(0,2);
      if (!negative) g.tests.push(test);
      else if (!positive) g.tests.push({...test,op:inverse[test.op]});
    }
    g.tests.sort(sort);
  }
  const live=groups.filter(g=>g.live);
  requireThat(live.length,"No admissible reply case");
  const queries=[];
  for (const g of live) {
    const terms=g.tests.map(term);
    queries.push(and([...terms,no(g.route)]));
    for (const [i,t] of terms.entries()) queries.push(and([...terms.slice(0,i),no(t)]));
  }
  const answers=check(queries);
  for (const g of live) {
    g.partial=answers.shift();
    g.tests=g.tests.filter(()=>answers.shift());
  }
  live.sort((a,b)=>Number(a.partial)-Number(b.partial) || a.tests.length-b.tests.length);
  const simple=g=>!g.partial && g.tests.length && g.tests.length<=10;
  const entry=g=>({to:g.to,condition:{all:g.tests}});
  // With several outcomes a label like "otherwise" can hide the tie.
  if (live.length>2 && live.every(simple)) return live.map(entry);
  const other=live.pop();
  if (!live.length) return [{to:other.to}];
  if (!live.every(simple)) return decisionFormulas(plan,h,check);
  return [...live.map(entry),{to:other.to,condition:{otherwise:live.map(g=>g.tests)}}];
}
