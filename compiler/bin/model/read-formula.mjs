// Describe an already checked result. Resolve local bindings at the
// declaration, including the payload of each arm of a stored variant.
// A repeated helper can expand exponentially, so limit the description
// separately from the work needed to validate a read.
import {evaluate} from "./decision-rule.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {examples} from "./sample-values.mjs";

export function readFormula(result,paths) {
  const limit=Symbol();
  let left=512,bytes=32768;
  function spend(value) {
    if (typeof value==="string") bytes-=value.length;
    if (--left<0 || bytes<0) throw limit;
    return value;
  }
  function scalar(x) {
    if (!Array.isArray(x)) return spend(x);
    spend();
    const [op,key,type]=x;
    if (op==="field") {
      if (!paths.has(key)) throw limit;
      return [op,spend(paths.get(key)),type];
    }
    return [op,...x.slice(1).map(scalar)];
  }
  function term(x) {
    spend();
    if (x.path) return {from:spend(x.path)};
    if (Object.hasOwn(x,"literal")) return {literal:spend(x.literal)};
    if (x.expr) return {calc:scalar(x.expr)};
    if (x.join) return {join:x.join.map(term)};
    if (x.fields) return {record:Array.from(x.fields,([k,v])=>({name:spend(k),value:term(v)}))};
    if (x.tag) return {tag:spend(x.tag),...x.payload && {payload:term(x.payload)}};
    if (x.cases) return {match:spend(x.match),cases:x.cases.map((v,i)=>({tag:spend(x.tags[i]),value:term(v)}))};
    throw limit;
  }
  try { return term(result); }
  catch (e) { if (e!==limit) throw e; }
}

export function readAnswer(formula,state,{start,now}={}) {
  const vars={saved:state.value,start,now};
  function run(x) {
    if (x.from) return observed(vars,x.from);
    if (Object.hasOwn(x,"literal")) return x.literal;
    if (x.calc) return evaluate(x.calc,vars);
    if (x.join) return x.join.map(get).join("");
    if (x.record) return Object.fromEntries(x.record.map(({name,value})=>[name,get(value)]));
    if (x.tag) return {tag:x.tag,...x.payload && {value:get(x.payload)}};
    if (x.match) {
      const stored=observed(vars,x.match);
      const arm=x.cases.find(c=>c.tag===stored?.tag);
      if (arm) return get(arm.value);
    }
  }
  function get(x) {
    const value=run(x);
    requireThat(value!==undefined,"Unresolved public result for "+state.tag);
    return value;
  }
  return get(formula);
}

export class ReadMismatch extends Error {}

// Input examples challenge the derivation and the actual generated
// dispatcher. They may be unreachable. Never write them to the database.
export function probeRead(fresh,view,tag,formula) {
  const {machine,layout}=fresh;
  const type=layout.states[machine.version][tag], witnesses=[];
  for (const value of examples({...fresh,onSampleTrap(){}},type,8)) {
    const state=type===null?{tag}:{tag,value};
    machine.protocol.state(machine.version,state);
    const expected=readAnswer(formula,state);
    let actual;
    try { actual=fresh.views[view](structuredClone(state)); }
    catch (e) { throw new ReadMismatch(view+" failed on validated "+tag+" · "+e.message); }
    if (!same(actual,expected)) throw new ReadMismatch(view+" differs from the checked result in "+tag);
    witnesses.push({state,actual});
  }
  if (!witnesses.length) return {count:0};
  return {count:witnesses.length,digest:hash(JSON.stringify(witnesses)),example:witnesses[0]};
}
