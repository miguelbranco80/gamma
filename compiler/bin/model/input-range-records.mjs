import {mismatch} from "./input-range-checks.mjs";
import {requireThat,same} from "./load.mjs";
import {model} from "./solver-values.mjs";
import {rename} from "./source-prefix.mjs";

// Share a proof across occurrences of the same parent and field only.
export function recordQueries(records) {
  const types=new Map(records.map(r=>[r.name,r])), queries=new Map();
  mismatch(types.size===records.length,"Ambiguous input record");
  return (type,fields,key,scalar)=>{
    const r=types.get(type);
    if (!r) return;
    const members=Object.keys(fields);
    mismatch(same(r.fields,fields) && same(r.variables.map(v=>v.field),members) &&
      r.variables.every((v,i)=>v.id==="x"+i) &&
      r.variables.some(v=>v.field===key && v.type==="number"),"Different input record "+type);
    const coordinate=type+"."+key;
    if (!queries.has(coordinate)) {
      queries.set(coordinate,{...scalar,parent:{type,key},record:r});
    }
    return queries.get(coordinate);
  };
}

// For any valid record P(y,s), replace y with x and keep all siblings s.
// Prove listed(x) iff P(x,s) for *every* such record. Projecting only
// values that occur somewhere would silently lose e.g. low <= high.
function replacement(r,key) {
  const ties=r.variables.map(({id,field})=>
    "(assert (= "+rename(id,1)+" "+(field===key?"x0":rename(id,0))+"))\n");
  return "; Original record is valid. Only "+r.name+"."+key+" can change.\n"+
    "(declare-const x0 Int)\n"+rename(r.smt,0)+"(assert "+rename(r.valid,0)+")\n"+
    rename(r.smt,1)+ties.join("")+"(define-fun admitted () Bool "+rename(r.valid,1)+")\n";
}

// A model supplies replay data only. Even if every member is correlated,
// this record can witness a valid sibling for a different input.
export function recordTrial(run,{parent,record:r},seeds) {
  const {type,key}=parent;
  if (!seeds.has(type)) {
    const base=r.smt+"(assert "+r.valid+")\n(check-sat)\n";
    requireThat(run(base)==="sat","No valid record found");
    const ids=r.variables.map(v=>v.id).join(" ");
    const answer=run(base+"(get-value ("+ids+"))\n");
    requireThat(answer.startsWith("sat\n"),"Missing valid record "+type);
    seeds.set(type,model(r,answer.slice(4)));
  }
  const seed=seeds.get(type);
  return {smt:replacement(r,key),input:value=>({...seed,[key]:value}),
    conflict:"Could not prove one range for every valid record"};
}
