// A helper returning a tagged value can choose a different string on
// each route. Its inactive constructors can have dummy scalar terms.
// Collect possible tests and results, then ask which small equation
// actually holds on the exit. An ordinal alone cannot identify the text.
import {expressionTerm} from "./decision-rule.mjs";
import {and,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";

function typed(h,strings,expr,type) {
  const bad=[], [sort,term]=expressionTerm(h,expr,strings,bad);
  requireThat(sort===type,"Wrong text selection type");
  return {term,bad};
}

function mismatch(h,strings,expr,actual) {
  const {term,bad}=typed(h,strings,expr,"string");
  return or([...bad,"(distinct "+actual+" "+term+")"]);
}

// Check the test itself on every execution. A result may read an
// optional field only when the selected branch implies its presence.
export function stringErrors(h,strings,expr,actual) {
  requireThat(expr[0]==="ite" && expr.length===4,"Expected a binary text choice");
  const [,test,yes,no]=expr;
  const {term,bad}=typed(h,strings,test,"boolean");
  return [...bad,and([term,mismatch(h,strings,yes,actual)]),
    and(["(not "+term+")",mismatch(h,strings,no,actual)])];
}

function simple(x) {
  if (typeof x==="string") return {literal:x};
  if (x[0]==="field") return {key:x[1]};
  if (x[0]==="word") return {word:x};
}

// Bounded proposal search. Try one value, or two values selected by
// one of the original tests. Rebuild the winning equation in proveCases.
export function chooseString(h,strings,expr,actual,when,check) {
  if (!Array.isArray(expr) || expr[0]!=="ite") return;
  const tests=new Map(), leaves=new Map();
  function visit(x) {
    if (Array.isArray(x) && x[0]==="ite") {
      tests.set(JSON.stringify(x[1]),x[1]);
      visit(x[2]);
      visit(x[3]);
      return;
    }
    // A literal is just a proposal. It must be in the checked dictionary
    // and the equation must hold for every live assignment on this exit.
    if (typeof x==="number") x=strings[x];
    if (x!==undefined && simple(x)) leaves.set(JSON.stringify(x),x);
  }
  visit(expr);
  if (!leaves.size || leaves.size>8 || tests.size>16) return;
  const choices=[...leaves.values()];
  const different=choices.map(v=>mismatch(h,strings,v,actual));
  const ways=[];
  for (const test of tests.values()) {
    const {term,bad}=typed(h,strings,test,"boolean");
    ways.push({test,bad:[or(bad),...different.map(x=>and([term,x])),
      ...different.map(x=>and(["(not "+term+")",x]))]});
  }
  const fails=check([...different,...ways.flatMap(w=>w.bad)].map(x=>and([when,x])));
  const pick=()=>choices[fails.splice(0,choices.length).indexOf(false)];
  const fixed=pick();
  if (fixed!==undefined) return simple(fixed);
  for (const {test} of ways) {
    const unsafe=fails.shift(), yes=pick(), no=pick();
    if (!unsafe && yes!==undefined && no!==undefined) return {formula:["ite",test,yes,no]};
  }
}
