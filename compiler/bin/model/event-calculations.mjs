// A single source exit can choose between two computed results. Keep
// one copy of the shared test. Exercise equality separately from both
// strict orders, even if the source groups it with one of them.
import {formulaReader} from "./decision-formula.mjs";
import {expressionTerm} from "./decision-rule.mjs";
import {layoutCheck} from "./event-options.mjs";
import {recordChoice,recordPaths} from "./event-record-choice.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat,same} from "./load.mjs";

const cap=16;

// Offer ordinary one-exit callers only when a request actually has a
// choice to inspect. This filter is never a premise of the proof.
export function conditionalRequest(plan,h) {
  const [s]=h.routes[0].sends;
  try {
    const reader=formulaReader(plan,h);
    return Object.values(s.fields).some(term=>reader.term(term)?.[0]==="ite");
  } catch { return false; }
}

export function arms(value) {
  if (value.formula?.[0]!=="ite") return;
  let [,test,yes,no]=value.formula;
  while (test?.[0]==="not") {
    test=test[1];
    [yes,no]=[no,yes];
  }
  return {test,yes,no};
}

function common(cell) {
  const tests=cell.values.map(v=>arms(v.value)?.test).filter(t=>t!==undefined);
  if (tests.length && tests.every(t=>same(t,tests[0]))) return tests[0];
}

// Propose the short-circuit paths in evaluation order. On a tie, a
// later equality test may be redundant. The solver drops impossible
// paths, then the certificate checks the survivors from scratch.
function alternatives(test) {
  const out=[];
  let fuel=256;
  function visit(x,rule,emit) {
    requireThat(--fuel>0 && out.length<64,"Too many calculation paths");
    if (typeof x==="boolean") return emit(rule,x);
    const [op,a,b,c]=x;
    if (op==="not") return visit(a,rule,(r,v)=>emit(r,!v));
    if (op==="ite") return visit(a,rule,(r,v)=>visit(v?b:c,r,emit));
    if (op==="and" || op==="or") {
      const pass=op==="and";
      const more=(i,r)=>i===x.length ? emit(r,pass) :
        visit(x[i],r,(next,v)=>v===pass ? more(i+1,next) : emit(next,v));
      return more(1,rule);
    }
    if (["<",">","<=",">=","=","distinct"].includes(op)) {
      const known=rule.find(t=>["<","=",">"].includes(t[0]) && same(a,t[1]) && same(b,t[2]));
      if (known) return emit(rule,op==="distinct" ? known[0]!=="=" : op.includes(known[0]));
    }
    if (["<",">","<=",">="].includes(op)) {
      for (const sign of ["<","=",">"]) emit([...rule,[sign,a,b]],op.includes(sign));
      return;
    }
    emit([...rule,x],true);
    emit([...rule,["not",x]],false);
  }
  visit(test,[],(rule,take)=>out.push({rule,take}));
  return out;
}

// Prefer examples that would distinguish a missed cutoff, a coefficient
// changed to zero, or an identifier swap. These extra restrictions are
// only for the first search. They never appear in any certificate.
export function calculationExample(h,cell,strings,part) {
  const terms=[];
  if (part!==undefined) {
    const cases=cell.calculation.cases, {rule,take}=cases[part];
    // If a check ends the choice early, try data that would have
    // selected the other result had that check gone the other way.
    const opposite=cases.find(c=>c.take!==take && c.rule.length>rule.length &&
      same(c.rule.slice(0,rule.length-1),rule.slice(0,-1)));
    if (opposite) terms.push(calculationTerm(h,opposite.rule.slice(rule.length),strings));
    else if (part!==0) return;
  }
  const names=new Set(), factors=new Set();
  function collect(x) {
    if (!Array.isArray(x)) return;
    if (x[0]==="*") for (const v of x.slice(1)) if (v?.[0]==="field") factors.add(h.vars[v[1]]);
    x.slice(1).forEach(collect);
  }
  for (const {field,type,value} of cell.values) if (field.startsWith("sent.")) {
    if (type==="String" && value.key) names.add(h.vars[value.key]);
    collect(value.formula);
  }
  if (names.size>1) terms.push("(distinct "+[...names].join(" ")+")");
  for (const v of factors) terms.push("(distinct "+v+" 0)");
  if (terms.length) return and(terms);
}

// An optional payload may be available only on the source exit. Keep
// all presence and safe-integer obligations under the same guard.
export function calculationTerm(h,rule,strings,errors=[]) {
  return expressionTerm(h,["and",...rule],strings,errors)[1];
}

export function calculation(h,cell,strings,when,check,p) {
  const test=common(cell);
  if (!Array.isArray(test)) return;
  try {
    let record;
    if (!cell.queue) {
      // The scalar projection can omit a member at its depth or width
      // limit. A whole-record label also needs the generated schema.
      const {layout,machine}=p;
      layoutCheck(layout,h,{saved:layout.states[machine.version][h.from],input:layout.events[h.event],
        start:["record",layout.context],now:"Instant"},true);
      record=recordChoice(h,cell);
    }
    const paths=record ? recordPaths(record) : alternatives(test), errors=[];
    const terms=paths.map(c=>calculationTerm(h,c.rule,strings,errors));
    const [unsafe,...live]=check([or(errors),...terms].map(x=>and([when,x])));
    const cases=paths.filter((_,i)=>live[i]);
    if (!unsafe && cases.length && cases.length<=cap) return {test,cases,...record && {record}};
  } catch { /* The original field equations stand on their own. */ }
}

// The field equations are checked against the actual saved and sent
// terms separately. Here check that every published subcase must select
// the indicated side of their shared condition.
export function calculationProof(h,cell,strings,errors) {
  const {test,cases,record}=cell.calculation;
  requireThat(Array.isArray(test) && same(test,common(cell)) && cases.length && cases.length<=cap,
    "Changed calculation test or missing paths");
  if (!cell.queue || record) {
    requireThat(record && same(record,recordChoice(h,cell)),"Changed conditional record");
    const paths=recordPaths(record);
    requireThat(cases.every(c=>paths.some(x=>same(x,c))),"Changed record comparisons");
  }
  const decision=calculationTerm(h,[test],strings,errors);
  return cases.map(({rule,take})=>{
    requireThat(Array.isArray(rule) && typeof take==="boolean","Invalid calculation case");
    const term=calculationTerm(h,rule,strings,errors);
    errors.push(and([term,take ? "(not "+decision+")" : decision]));
    return term;
  });
}
