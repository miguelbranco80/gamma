// Propose congruences by widening a singleton. If a transition escapes
// the current class, its output and our seed must agree modulo any valid
// divisor. Their difference shrinks the candidate by a gcd. No unrolling
// or bound on the number of ticks is involved.
import {and,numeric,or} from "./induction-logic.mjs";
import {requireThat} from "./load.mjs";
import {model} from "./solver-values.mjs";
import {solve} from "./source-prefix.mjs";

const sides=["source","projection"];
const literal=n=>n<0n?"(- "+(-n)+")":String(n);
const relative=(value,start)=>start?"(- "+value+" "+start+")":value;
const residue=(x,m,r)=>"(= (mod "+x+" "+m+") "+r+")";
function gcd(a,b) {
  if (b<0n) b=-b;
  while (b) [a,b]=[b,a%b];
  return a;
}

// Both representations can supply counterexamples. No constraints from
// one side restrict the other's transition. These models are hints only.
function proposal(header,edges,bytes,until) {
  const id="x0_0"; // The unrenamed header declares only xN, tN and gN_M.
  function sample(cases) {
    const script=header+"(declare-const "+id+" Int)\n(assert "+or(cases)+")\n(check-sat)\n";
    function run(s) {
      const left=Math.floor(until-performance.now());
      requireThat(left>0,"Residue discovery limit");
      return solve(s,{bytes},Math.min(500,left));
    }
    const status=run(script);
    if (status==="unsat") return;
    requireThat(status==="sat","Unresolved residue");
    const result=run(script+"(get-value ("+id+"))\n");
    requireThat(result.startsWith("sat\n"),"Missing residue example");
    return BigInt(model({variables:[{id,type:"number",field:"out"}]},result.slice(4)).out);
  }
  const output=e=>"(= "+id+" "+e.post+")";
  const seed=sample(edges.filter(e=>e.initial).map(e=>and([e.selected,output(e)])));
  if (seed===undefined) return;
  let m=0n;
  for (let i=0;i<8;i++) {
    const r=m?((seed%m)+m)%m:seed;
    const inClass=x=>m?residue(x,m,r):"(= "+x+" "+literal(seed)+")";
    const escape=sample(edges.map(e=>and([e.selected,e.pre?inClass(e.pre):"true",
      "(not "+inClass(e.post)+")",output(e)])));
    if (escape===undefined) {
      if (m>1n && m<=BigInt(Number.MAX_SAFE_INTEGER)) return {modulus:Number(m),remainder:Number(r)};
      return;
    }
    m=gcd(m,escape-seed);
    if (m<=1n) return;
  }
}

// Only the opening state's self edges may assume a precondition. Include
// every other incoming edge as a base case, even a path from a state we
// expect never to reach. Drop a field on any missing source or scalar slot.
export function openingResidues(entries,state,header,bytes) {
  const incoming=entries.filter(e=>e.r.to===state);
  const init=incoming.find(e=>e.h.from===null);
  const self=incoming.find(e=>e.h.from===state);
  if (!self || !init) return [];
  const keys=Object.keys(self.h.shape).filter(k=>(k==="saved" || k.startsWith("saved.")) && numeric(self.h.shape[k]));
  const found=[],until=performance.now()+1600;
  for (const field of keys.slice(0,4)) {
    const start=Object.keys(init.h.vars).find(k=>k.startsWith("start.") && numeric(init.h.shape[k]) &&
      sides.every(s=>init[s].saved[field]===init.h.vars[k]));
    if (incoming.some(e=>sides.some(s=>e[s].saved[field]===undefined)) ||
        entries.some(({h})=>h.from===state && (!h.vars[field] || !numeric(h.shape[field])) ||
          start && (!h.vars[start] || !numeric(h.shape[start])))) continue;
    const edges=incoming.flatMap(e=>sides.map(s=>{
      const base=start && e.h.vars[start];
      return {initial:e.h.from===null,selected:e[s].selected,
        pre:e.h.from===state && relative(e.h.vars[field],base),post:relative(e[s].saved[field],base)};
    }));
    try {
      const phase=proposal(header,edges,bytes,until);
      if (phase) found.push({field,...start && {start},...phase});
    } catch { /* No hint on a timeout or an unrepresentable model value. */ }
  }
  return found;
}

// Reconstruct the proof entirely from the two edge lists, not from the
// search models. Keep each obligation independent of the other proposals.
export function residueProof(entries,state,facts) {
  const term=(f,h,x)=>residue(relative(x,f.start && h.vars[f.start]),f.modulus,f.remainder);
  const at=h=>and(facts.map(f=>term(f,h,h.vars[f.field])));
  const defs=[],lost={};
  for (const side of sides) {
    const failures=[];
    for (const f of facts) for (const e of entries) if (e.r.to===state) {
      const pre=e.h.from===state?term(f,e.h,e.h.vars[f.field]):"true";
      failures.push(and([e[side].selected,pre,"(not "+term(f,e.h,e[side].saved[f.field])+")"]));
    }
    lost[side]=side+"ResidueLoss";
    defs.push("(define-fun "+lost[side]+" () Bool "+or(failures)+")");
  }
  return {at,lost,definitions:"; Candidate congruences "+JSON.stringify(facts)+"\n"+defs.join("\n")+"\n"};
}
