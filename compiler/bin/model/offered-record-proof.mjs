// Track the record created on one particular read decision through
// arbitrary later handlers, including re-entry and buffered callers.
// These names exist only in the proof. A later refusal forgets the offer.
import { sourceSteps } from "../core/graph.mjs";
import {checkEffects} from "./decision-coverage.mjs";
import {inductRelations,relationCertificate} from "./induction.mjs";
import {and,invariant,or} from "./induction-logic.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {query,wrong} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";
import {leaves,named,project} from "./whole-record.mjs";

const before="offerPresent";
const memory=i=>"offerField"+i;
const copy=i=>"currentField"+i;
const wire=key=>key.split(".").map(wireKey).join(".");
export const limits={bytes:8<<20,fields:16,records:4,samples:6,decisions:256,stores:16,
  search:{steps:7,goals:12,paths:36,perGoal:8,assignments:8}};

export function* offeredRecords(p,row) {
  const {layout:l,machine:m}=p, {claim:c}=row;
  const state=l.states[m.version][c.to];
  for (const [record,at] of named(l,state,"saved")) {
    if (!at || !wire(c.field).startsWith(at+".")) continue;
    for (const [operation,op] of Object.entries(l.operations)) if (op.mode==="write") {
      const sent=named(l,op.payload,"sent").get(record);
      if (sent) yield {state:c.state,event:c.event,line:c.line,to:c.to,at,record,sent,operation,
        quantity:wire(c.field).slice(at.length+1),requires:row.proof.digest};
    }
  }
}

function projection(plan,p,c) {
  const {layout:l,machine:m}=p;
  const origin=plan.handlers.filter(h=>h.from===c.state && h.event===c.event);
  requireThat(!plan.gaps.length && origin.length===1 && origin[0].line===c.line &&
    origin[0].routes.some(r=>r.to===c.to) && p.info.digest===plan.digest && !m.local,
    "Incomplete offer origin");
  const schema=leaves(l,c.record), fields=[...schema.keys()];
  const locations=new Map(plan.states.map(s=>[s.tag,named(l,l.states[m.version][s.tag],"saved").get(c.record)]));
  requireThat(schema.has(c.quantity) && fields.length<=limits.fields && locations.get(c.to)===c.at &&
    named(l,l.operations[c.operation].payload,"sent").get(c.record)===c.sent,"Missing offered record");
  const states=new Map(), shapes=new Map();
  for (const {tag,shape} of plan.states) {
    const facts=[{a:before,op:"==",b:true}];
    if (locations.get(tag)) for (const i of fields.keys()) facts.push({a:copy(i),op:"==",b:memory(i)});
    states.set(tag,{tag,facts,excluded:true});
    shapes.set(tag,shape);
  }
  function saved(tag,terms,shape,vars) {
    const path=locations.get(tag);
    if (!path) return;
    const record=project(schema,terms,shape,path);
    for (const [i,k] of fields.entries()) vars[copy(i)]=record.get(k).term;
  }
  let header="; Last offer at "+plan.digest+"\n; "+JSON.stringify(c)+"\n"+plan.smt+
    "(declare-const "+before+" Bool)\n";
  for (const [i,k] of fields.entries()) {
    const sort=schema.get(k)==="Bool"?"Bool":"Int";
    header+="; "+memory(i)+" = "+k+"\n(declare-const "+memory(i)+" "+sort+")\n";
  }
  const sites=[], steps=[];
  for (const {h,r,post:updates,guard} of sourceSteps(plan)) {
    const selected=h===origin[0], issued=selected && r.to===c.to;
    const pre={[before]:h.from===null?"false":before}, post={};
    saved(h.from,h.vars,h.shape,pre);
    saved(r.to,updates,shapes.get(r.to),post);
    post[before]=selected?String(issued):pre[before];
    for (const i of fields.keys()) {
      pre[memory(i)]=memory(i);
      post[memory(i)]=issued?post[copy(i)]:memory(i);
    }
    const step={h,r,pre,post,id:"recordStep"+steps.length,guard:and([guard,h.valid])};
    steps.push(step);
    for (const s of r.sends) if (s.operation===c.operation) {
      requireThat(s.kind==="write" && s.when,"Missing write guard");
      sites.push({step,s,record:project(schema,s.fields,s.shape,c.sent)});
    }
  }
  requireThat(sites.length,"No offer write sites");
  return {header,states,steps,operations:[],rules:[],sites,fields};
}

// Recheck induction and every issue site in a standalone script. A
// satisfiable field query is a hole in this argument. Only a concrete
// replay can demonstrate an actual mismatch.
export function proveOfferedRecord(plan,p,c) {
  checkEffects(plan);
  const model=projection(plan,p,c), {header,sites,fields,states}=model;
  const {proof,stats}=inductRelations(model);
  const base=relationCertificate(model);
  requireThat(base.startsWith(header) && hash(base)===proof.digest,"Changed record induction");
  let script=header+"(push 1)\n"+base.slice(header.length)+"(pop 1)\n";
  const enabled=sites.map(({step:{h,guard,pre},s})=>and([guard,invariant(states.get(h.from),pre),s.when]));
  const violation=condition=>or(sites.map((site,j)=>and([enabled[j],condition(site)])));
  script+="; Possible write? Can it be missing the last offer?\n"+query(or(enabled))+
    query(violation(({step})=>"(not "+step.post[before]+")"));
  for (const [i,k] of fields.entries()) {
    script+="; Can "+k+" differ on any write?\n"+
      query(violation(({step,record})=>wrong(record.get(k).term,step.post[memory(i)])));
  }
  const expected=solve(script,limits).split("\n");
  requireThat(expected.length===fields.length+4 && expected.every(s=>s==="sat" || s==="unsat") &&
    same(expected.slice(0,4),["sat","unsat","sat","unsat"]),"No verified offer before every write");
  const kept=fields.filter((_,i)=>expected[i+4]==="unsat");
  return {claim:{...c,fields,kept,sites:[...new Set(sites.map(x=>x.s.line))]},stats,script,
    proof:{digest:hash(script),solver:proof.solver,expected}};
}
