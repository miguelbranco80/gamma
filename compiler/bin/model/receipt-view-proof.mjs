// Compare public answers to the same receipt. A route can change the
// terminal tag without changing any view. Conversely, a shared tag can
// carry different data. Work from the checked view expressions directly.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkEffects} from "./decision-coverage.mjs";
import {typeOf} from "./guard-reference.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {receiptBounds,receiptEquation} from "./receipt-equation.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {query,typeAt} from "./reply-result.mjs";
import {rename,solve} from "./source-prefix.mjs";

export const viewLimits={...receiptBounds,questions:8,fields:16,values:32};
const equal=(a,b)=>"(= "+a+" "+b+")";

export function checkedViewFields(plan,p) {
  checkEffects(plan);
  freshReplyStates(plan,p);
  requireThat(!plan.gaps.length && !p.machine.local && !p.machine.keyedReplies?.size && !p.machine.source.task &&
    !Object.values(p.machine.source.states).some(s=>s.defer.length) && plan.assignments.open===0 &&
    !plan.assignments.unlisted && plan.guards.checked===plan.guards.branches &&
    plan.viewProjection?.open===0 && !plan.viewProjection.noResult &&
    plan.viewProjection.checked+plan.viewProjection.infeasible===plan.viewProjection.pairs,
    "Need checked decisions, scalar views and a single machine without deferred or keyed inputs");
  const {fields}=replyInventory(plan,p);
  requireThat(fields.length && fields.length<=viewLimits.fields &&
    fields.every(f=>!f.unsupported),"Need fully represented public fields");
  const results=new Map(plan.viewReads.views.map(v=>[v.view,v.result]));
  return fields.map(f=>{
    const path=[f.view,...f.to].join(".");
    if (f.type!=="Option") return {path,type:typeOf(f.type)};
    // Use the declared result and wire layout. Even a view that always
    // returns None must keep the type of the absent payload.
    const shape=typeAt(p.layout,results.get(f.view),f.to);
    requireThat(shape?.[0]==="Option","Missing optional view type "+path);
    const inner=typeAt(p.layout,shape[1],[]);
    requireThat(["Bool","String","Nat","Int","Instant","Duration"].includes(inner),
      "Need a scalar payload for "+path);
    return {path,type:"Option",inner:typeOf(inner)};
  });
}

// Ask about a public constant only after a real agreeing pair supplied
// it. An unrecognized string cannot be identified by an invented index.
function literal(plan,{type,inner},value) {
  if (type==="Option") {
    if (value?.tag==="None") return {has:"false"};
    if (value?.tag!=="Some") return;
    const item=literal(plan,{type:inner},value.value);
    if (item!==undefined) return {has:"true",item};
    return;
  }
  if (type==="String" && typeof value==="string") {
    const i=plan.strings.indexOf(value);
    if (i>=0) return String(i);
  }
  if (type==="Bool" && typeof value==="boolean") return String(value);
  if (type==="Int" && Number.isSafeInteger(value)) return value<0?"(- "+(-value)+")":String(value);
}

// Never compare a missing count to zero. The payload is observable
// exactly when its tag says Some. A missing term is safe only if the
// compiler explicitly projected None on this route.
function project(r,side,{path,type,inner}) {
  function term(key,sort) {
    requireThat(r.views?.shape[key]===sort && r.views.fields[key],"Missing view assignment for "+key);
    return rename(r.views.fields[key],side.index);
  }
  if (type!=="Option") return term(path,type);
  const has=term(path+".#isSome","Bool");
  return has==="false"?{has}:{has,item:term(path+".#Some",inner)};
}

function agrees({type},a,b) {
  if (type!=="Option") return equal(a,b);
  const tags=equal(a.has,b.has);
  if (a.has==="false" || b.has==="false") return tags;
  return and([tags,"(=> "+a.has+" "+equal(a.item,b.item)+")"]);
}

export function receiptViewFormula(p,plan,q,fields,observations) {
  const {header,a,c,common,possible}=receiptEquation(p,plan,q);
  const paths=[];
  const projection=(side,r)=>fields.map(f=>project(r,side,f));
  // Keep even the loss routes where issuing this read was not proved.
  // Dropping them could make the negative query too easy to discharge.
  for (const left of a.routes) for (const right of c.routes) {
    const direct=projection(a,left),lookup=projection(c,right);
    paths.push({direct,lookup,when:and([left.when,right.when])});
  }
  const any=f=>or(paths.map(s=>and([s.when,f(s.direct,s.lookup)])));
  const sameFields=fields.map((f,i)=>(x,y)=>agrees(f,x[i],y[i]));
  const all=(x,y)=>and(sameFields.map(eq=>eq(x,y)));
  const counter=f=>any((x,y)=>"(not "+f(x,y)+")");
  const tests=[counter(all),any(all)];
  for (const eq of sameFields) tests.push(counter(eq),any(eq));
  const anchors=[];
  for (const [i,f] of fields.entries()) {
    const values=new Map();
    for (const {direct,lookup} of observations) if (same(direct[i],lookup[i]))
      values.set(JSON.stringify(direct[i]),direct[i]);
    for (const value of values.values()) {
      const token=literal(plan,f,value);
      if (token===undefined || anchors.length>=viewLimits.values) continue;
      anchors.push({path:f.path,value});
      const matches=x=>agrees(f,x[i],token);
      const misses=(x,y)=>and([matches(x),f.type==="Option"?"(not "+matches(y)+")":
        "(distinct "+y[i]+" "+token+")"]);
      tests.push(any(misses),any((x,y)=>misses(y,x)));
    }
  }
  const script="; "+plan.digest+"\n; "+JSON.stringify(q)+"\n"+header+"\n"+query(possible)+
    "; Test public disagreement and agreement, then each field and the two directions.\n(assert "+common+")\n"+
    tests.map(query).join("");
  return {script,anchors};
}

// SAT may be unreachable. UNSAT on the larger set excludes the pair
// on every concrete execution covered by the same decision projection.
export function viewFindings(fields,anchors,expected) {
  const proof=expected.slice();
  requireThat(proof.shift()==="sat" && proof.length===2*(1+fields.length+anchors.length) &&
    proof.every(s=>s==="sat" || s==="unsat"),"Missing public comparison answers");
  const verdict=()=>{
    const same=proof.shift()==="unsat",different=proof.shift()==="unsat";
    requireThat(!(same && different),"Empty comparison");
    return same?"equal":different?"different":"open";
  };
  const all=verdict();
  const outcomes=fields.map(f=>({...f,relation:verdict()}));
  const implications=anchors.map(a=>({...a,directToLookup:proof.shift()==="unsat",lookupToDirect:proof.shift()==="unsat"}));
  return {all,outcomes,implications};
}

export function proveReceiptViews(p,plan,q,fields,observations,out,index=0) {
  const {script,anchors}=receiptViewFormula(p,plan,q,fields,observations);
  const expected=solve(script,viewLimits).split("\n");
  const result=viewFindings(fields,anchors,expected);
  const proof={digest:hash(script),expected};
  if (out) {
    proof.file="receipt-views-"+index+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return {...result,proof};
}
