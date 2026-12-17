// Hypotheses only. Recognize two parts of a total, with individual
// limits adding up to a possible ceiling. No field spelling matters.
import {formulaGraph} from "./shared-calculation.mjs";
import {requireThat,same} from "./load.mjs";

function arithmetic(plan,h) {
  const {reader,nodes}=formulaGraph(plan,h);
  const body=x=>x?.[0]==="node" ? nodes[x[1]].x : x;
  let fuel=1024;
  function expand(x) {
    requireThat(--fuel>0,"Allocation expression budget");
    const term=body(x);
    if (Number.isSafeInteger(term) || term[0]==="field") return term;
    return [term[0],...term.slice(1).map(expand)];
  }
  function choice(x,minimum) {
    const e=body(x);
    if (e?.[0]!=="ite") return;
    const t=body(e[1]);
    if (!Array.isArray(t) || !["<","<=",">",">="].includes(t[0])) return;
    const [a,b]=(t[0][0]==="<")===minimum ? e.slice(2) : [e[3],e[2]];
    if (same(t[1],a) && same(t[2],b)) return [a,b];
  }

  // Keep conditional limits intact. A zero branch around the entire
  // calculation may instead express the lower end of a target range.
  function limits(x,parts,depth=0) {
    requireThat(depth<=10 && parts.length<=4,"Too many possible limits");
    const lower=choice(x,true),higher=choice(x,false), e=body(x);
    if (lower) {
      for (const a of lower) limits(a,parts,depth+1);
    } else if (higher?.includes(0)) {
      parts.push({x:higher.find(v=>v!==0),clamped:x});
    } else if (!depth && e?.[0]==="ite" && (e[2]===0 || e[3]===0)) {
      limits(e[2]===0?e[3]:e[2],parts,depth+1);
    } else parts.push({x});
  }
  // A reported discrepancy can distinguish a target from an
  // interchangeable total cap. Suppress both parts and their sum,
  // collect the remaining signed terms, and compare with the proposed
  // target. This only suggests a question. A repeated subtraction can
  // leave exactly the same terms behind and still fail the proof.
  function remainder(x,omit) {
    let used=false;
    const terms=new Map();
    function walk(x,scale) {
      requireThat(--fuel>0,"Discrepancy budget");
      if (omit.some(y=>same(x,y))) { used=true; return; }
      const e=body(x);
      if (e?.[0]==="+" || e?.[0]==="-") {
        walk(e[1],scale);
        walk(e[2],e[0]==="+" ? scale : -scale);
        return;
      }
      const key=JSON.stringify(x);
      terms.set(key,(terms.get(key)??0)+scale);
      if (!terms.get(key)) terms.delete(key);
    }
    walk(x,1);
    return {used,terms};
  }
  function direction(x,target,omit) {
    const {used,terms}=remainder(x,omit);
    if (!used || !terms.size) return;
    const want=remainder(target,[]).terms;
    if (terms.size===want.size) return [1,-1].find(sign=>
      [...terms].every(([key,n])=>want.get(key)===sign*n));
  }
  return {reader,body,expand,limits,direction,choice};
}

export function splitProposals(plan,h,r,state) {
  const {reader,body,expand,limits,direction,choice}=arithmetic(plan,h);
  const fields=Object.entries(state.shape).filter(([k,type])=>
    ["Nat","Int"].includes(type) && /^t\d+$/.test(r.updates[k]));
  if (fields.length<2 || fields.length>12) return [];
  const rows=fields.map(([field])=>({field,x:reader.term(r.updates[field])})), proposals=[];
  for (const b of rows) {
    const minus=body(b.x);
    if (minus?.[0]!=="-" || minus.length!==3) continue;
    const a=rows.find(a=>a!==b && same(a.x,minus[2]));
    if (!a) continue;
    const terms=[];
    limits(minus[1],terms);
    if (terms.length<2 || terms.length>3) continue;
    for (const t of terms) {
      const sum=body(t.x);
      if (sum?.[0]!=="+" || sum.length!==3) continue;
      const other=terms.filter(v=>v!==t);
      for (const goal of other) {
        const cap=other.find(v=>v!==goal);
        const ceilings=sum.slice(1).map(expand),target=expand(goal.x);
        const rest=rows.filter(v=>v!==a && v!==b);
        const hints=rest.flatMap(({x,field})=>{
          const sign=direction(x,goal.x,[a.x,b.x,minus[1]]);
          return sign?[{field,sign}]:[];
        });
        // With two interchangeable total limits and no further clue
        // there is no basis for calling one of them the target.
        if (!hints.length && cap && (!goal.clamped || cap.clamped)) continue;
        for (const pair of [[a,b],[b,a]]) {
          const parts=pair.map(({field},i)=>({field,limit:ceilings[i]}));
          const aligned=choice(a.x,true)?.some(x=>same(x,sum[pair.indexOf(a)+1]));
          const claim={parts,target,...cap && {capacity:expand(cap.clamped??cap.x)}};
          proposals.push({claim,aligned,hints,rest:rest.map(x=>x.field)});
        }
      }
    }
  }
  return proposals.slice(0,8);
}
