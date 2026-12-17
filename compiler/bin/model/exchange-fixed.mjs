// Additional implications for exchange fields. A write may carry a
// fixed literal or retain an input, a direct write field or a checked
// starting value through an arbitrary number of later decisions.
import {and,or} from "./induction-logic.mjs";
import {hash,same,wireKey} from "./load.mjs";
import {exchangeValue} from "./exchange-replay.mjs";
import {solve} from "./source-prefix.mjs";

const test=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const enabled=(h,r)=>and([h.domain,r.when]);
const differ=(x,y)=>x && y ? "(distinct "+x+" "+y+")" : "true";
const writes=(r,op)=>r.sends.filter(s=>s.kind==="write" && s.operation===op);

// An optional slot that is never filled can rule out one arm of
// a choice. Check induction over every entry and stay, then every
// send of the operation, even sites outside this particular suffix.
function constant(plan,g,k,value) {
  const index=plan.strings.indexOf(value);
  if (index<0 || g.shape[k]!=="String") return;
  const operation=g.row.operation;
  const routes=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  const sites=routes.flatMap(({h,r})=>writes(r,operation).map(s=>({h,r,s})));
  const state=sites[0]?.h.from;
  if (!state || !sites.every(({h,s})=>h.from===state && s.shape[k]==="String" && s.fields[k])) return;
  const incoming=routes.filter(({r})=>r.to===state);
  const flags=Object.keys(sites[0].h.slots??{}).filter(f=>/^saved(?:\.\w+)*\.#isSome$/.test(f) &&
    incoming.every(({h,r})=>r.updates[f]==="false" ||
      h.from===state && h.vars[f] && r.updates[f]===h.vars[f])).slice(0,8);
  if (!flags.length) return;
  const off=h=>h.from===state ? and(flags.filter(f=>h.vars[f]).map(f=>"(not "+h.vars[f]+")")) : "true";
  const first=or(incoming.map(({h,r})=>and([enabled(h,r),off(h),or(flags.map(f=>r.updates[f]))])));
  const allowed=({h,r,s})=>and([enabled(h,r),off(h),s.when]);
  const bad=or(sites.map(t=>and([allowed(t),differ(t.s.fields[k],String(index))])));
  return {claim:{kind:"constant",operation,field:k,state,absent:flags,value},
    script:test(or(sites.map(allowed)))+test(first)+test(bad)};
}

// Remember one scalar from the selected occurrence. The invariant
// rules out returning to its input state. In the carrier state it
// also equates a saved coordinate to that remembered value. Other
// states are unrestricted, including those reached by deferred work.
function retained(plan,g,k,groups,proof) {
  const {h:source,row:{operation}}=g;
  const later=g.targets.find(t=>!t.direct);
  const state=later?.h.from,kind=g.shape[k];
  if (!state || state===source.from) return;
  const slot=Object.keys(later.h.shape).find(f=>/^saved(?:\.\w+)*$/.test(f) && later.h.shape[f]===kind &&
    later.h.vars[f] && later.h.vars[f]===later.s.fields[k]);
  if (!slot) return;
  let seed,from;
  if (g.row.direct) {
    const direct=groups.find(x=>x.h===source && x.row.scope==="same-decision" && x.row.operation===operation);
    const j=direct?.fields.indexOf(k);
    if (!(j>=0) || !direct.row.fields.some(f=>f.name===k.slice(5) && f.status==="determined" &&
        f.determinedBy==="exchange")) return;
    const query=direct.row.check+1+j;
    if (proof?.expected[direct.row.check]!=="sat" || proof.expected[query]!=="unsat") return;
    from={directBase:direct.row.check,directQuery:query,digest:proof.digest};
    seed=r=>writes(r,operation).find(s=>s.when==="true" && s.shape[k]===kind)?.fields[k];
  } else {
    const sample=source.routes.find(r=>r.to===state)?.updates[slot];
    const field=Object.keys(source.shape).find(x=>/^input(?:\.\w+)*$/.test(x) &&
      source.shape[x]===kind && sample && sample===source.vars[x]);
    if (!field) return;
    from={input:field};
    seed=()=>source.vars[field];
  }
  if (!source.routes.every(seed)) return;
  function violation(h,r,v) {
    const bad=writes(r,operation).map(s=>and([s.when,differ(s.fields[k],v)]));
    if (r.to===source.from) bad.push("true");
    if (r.to===state) bad.push(differ(r.updates[slot],v));
    return and([enabled(h,r),or(bad)]);
  }
  const base=or(source.routes.map(r=>violation(source,r,seed(r))));
  const next=or(plan.handlers.filter(h=>h.from!==null && h.from!==source.from).flatMap(h=>{
    const inv=h.from===state && h.vars[slot] ? "(= "+h.vars[slot]+" held)" : "true";
    return h.routes.map(r=>and([inv,violation(h,r,"held")]));
  }));
  const script=test(or(source.routes.map(r=>enabled(source,r))))+test(base)+
    "(push 1)\n(declare-const held "+(kind==="Bool"?"Bool":"Int")+")\n"+test(next)+"(pop 1)\n";
  return {claim:{kind:"retained",operation,field:k,state,slot,from,event:source.event,receivedIn:source.from},script};
}

// A successful handler can check an immutable starting value even
// when its request did not name it. Include every route issuing this
// operation or entering a state with any handler. A route to a state
// with no handlers can contribute only its own sends.
function* checkedStart(plan,g,k) {
  const {h:source,row:{operation}}=g;
  const sites=plan.handlers.flatMap(h=>h.routes.flatMap(r=>writes(r,operation).map(s=>({h,r,s}))));
  const start=Object.keys(plan.context).find(x=>!x.includes("#") && plan.context[x]===g.shape[k] &&
    source.vars[x] && sites.length && sites.every(({h,s})=>h.vars[x] && h.vars[x]===s.fields[k]));
  if (!start) return;
  const active=new Set(plan.handlers.map(h=>h.from));
  const possible=or(source.routes.map(r=>and([enabled(source,r),
    active.has(r.to) ? "true" : or(writes(r,operation).map(s=>s.when))])));
  const bad=or(sites.map(({h,r,s})=>and([enabled(h,r),s.when,differ(h.vars[start],s.fields[k])])));
  for (const [input,kind] of Object.entries(source.shape)) {
    if (kind!==g.shape[k] || !/^input(?:\.\w+)*$/.test(input) || !source.vars[input]) continue;
    const reject=and([possible,differ(source.vars[start],source.vars[input])]);
    yield {claim:{kind:"checkedStart",operation,field:k,start,from:{input},event:source.event,receivedIn:source.from},
      script:test(possible)+test(reject)+test(bad)};
  }
}

export function fixedFields(plan,groups,proof,bounds,gaps) {
  const jobs=new Map();
  for (const status of ["open","conditional"]) for (const g of groups) {
    const {row}=g, sample=row.example??row.pairs?.[0].before;
    if (!sample) continue;
    for (const field of row.fields.filter(f=>f.status===status)) {
      const k="sent."+field.name;
      const checks=status==="conditional" ? checkedStart(plan,g,k) :
        [constant(plan,g,k,exchangeValue(sample,k)),retained(plan,g,k,groups,proof)];
      for (const proposal of checks) {
        if (!proposal) continue;
        const key=JSON.stringify(proposal.claim);
        if (!jobs.has(key)) {
          if (jobs.size>=bounds.fields) {gaps.add("fixed field checks");break;}
          jobs.set(key,{...proposal,rows:[]});
        }
        jobs.get(key).rows.push({row,field});
      }
    }
  }
  if (!jobs.size) return;
  const list=[...jobs.values()];
  let script=plan.smt;
  for (const {claim,script:body} of list) {
    script+="; "+JSON.stringify(claim)+"\n"+body;
    if (script.length>bounds.bytes) { gaps.add("fixed field bytes"); return; }
  }
  let expected;
  try { expected=solve(script,bounds).split("\n"); }
  catch { gaps.add("fixed field solver"); return; }
  if (expected.length!==list.length*3 || expected.some(x=>!["sat","unsat","unknown"].includes(x))) {
    gaps.add("fixed field queries"); return;
  }
  if (expected.includes("unknown")) gaps.add("unknown");
  const claims=[];
  for (const [i,job] of list.entries()) {
    const query=i*3;
    if (!same(expected.slice(query,query+3),["sat","unsat","unsat"])) continue;
    const claim=claims.push({...job.claim,query})-1;
    const k=job.claim.field;
    for (const {row,field} of job.rows) {
      if (field.status==="disagreement") continue;
      const sides=[...(row.example?[row.example]:[]),...(row.pairs??[]).flatMap(p=>[p.before,p.after])];
      const bad=sides.some(s=>{
        const value=exchangeValue(s,k);
        if (value===undefined) return true;
        if (job.claim.kind==="constant") return !same(value,job.claim.value);
        const name=job.claim.from.input;
        if (!name) return false;
        const incoming=name.split(".").slice(1).map(wireKey).reduce((o,n)=>o?.[n],s.answer.payload);
        return !same(incoming,value);
      });
      Object.assign(field,{determinedBy:"exchange",fixedCheck:claim,status:bad?"disagreement":"determined"});
      delete field.reason;
    }
  }
  if (claims.length) return {script,report:{claims,proof:{file:"exchange-fields.smt2",digest:hash(script),expected}}};
}
