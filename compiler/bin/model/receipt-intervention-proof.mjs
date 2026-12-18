// A single caller may change the saved value while a read is outstanding.
// Use four independent decisions. Never keep the immediate loss → read
// link in addition to the loss → caller → read path.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {typeOf} from "./guard-reference.mjs";
import {and,or} from "./induction-logic.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {copy,input,link,saved,start} from "./order-formula.mjs";
import {receiptEquation} from "./receipt-equation.mjs";
import {checkedViewFields,viewFindings,viewLimits} from "./receipt-view-proof.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {query} from "./reply-result.mjs";
import {rename,solve} from "./source-prefix.mjs";
import {textEquations} from "./text-equations.mjs";

const eq=(a,b)=>"(= "+a+" "+b+")";
const not=x=>"(not "+x+")";
const plain=k=>!k.includes("#");
const scalars=new Set(["Int","Nat","Bool","String","Instant","Duration"]);
export const maxTerms=8;

export function callerDuringRead(p,plan,q,event) {
  const [h,other]=plan.handlers.filter(x=>x.from===q.checking && x.event===event);
  requireThat(h && !other && plan.callers.includes(event) && p.machine.inputs.events.has(event) &&
    !plan.timers.some(x=>x.event===event),"Need one ordinary caller handler while waiting for the read");
  requireThat(h.ambient && !h.ambient.bind && !h.ambient.cancel && !h.openGuard &&
    h.routes.length && h.routes.every(r=>!r.entered && r.to===q.checking && !r.sends.length && !r.localReplies.length),
    "Every route must stay without entering a state, issuing a request or cancelling the read");
  return h;
}

export function comparable(h,key,other) {
  return input(key) && start(other) && plain(key) && plain(other) && scalars.has(h.shape[key]) &&
    h.shape[key]===h.shape[other] && !!h.vars[key] && !!h.vars[other];
}

function literal(plan,type,value) {
  if (type==="String" && typeof value==="string") {
    const i=plan.strings.indexOf(value);
    if (i>=0) return String(i);
  }
  if (type==="Bool" && typeof value==="boolean") return String(value);
  if (type==="Int" && Number.isSafeInteger(value)) return value<0?"(- "+(-value)+")":String(value);
}

// Only ask for a concrete consequence when BOTH public values can be
// expressed in this exact plan. An unknown string has no literal ID.
export function displayChange(plan,fields,{path,before,after}) {
  const index=fields.findIndex(f=>f.path===path);
  if (index<0 || same(before,after)) return;
  const token=x=>literal(plan,fields[index].type,x);
  const a=token(before),b=token(after);
  if (a!==undefined && b!==undefined) return {index,a,b};
}

export function interventionPrefix(plan,copies) {
  const prefix=Array.from({length:copies},(_,i)=>rename(plan.smt,i)).join("\n");
  return prefix+textEquations(plan,copies,viewLimits.bytes);
}

export function interventionProblem(p,plan,q,event,fields) {
  requireThat(same(checkedViewFields(plan,p),fields) && fields.every(f=>scalars.has(f.type)),
    "Need every scalar display field");
  const h=callerDuringRead(p,plan,q,event);
  const {a,b,c}=receiptEquation(p,plan,q);
  const d=copy(h,3),read=q.recovered.split("::")[0];
  const edges=b.routes.filter(r=>r.to===q.checking).map(r=>({
    transfer:and([r.when,link(d.vars,r.updates,saved)]),
    sends:r.sends.filter(s=>s.kind==="read" && s.operation===read).map(s=>rename(s.when,b.index))
  }));
  requireThat(a.routes.length*c.routes.length*edges.length*d.routes.length<=viewLimits.routes,
    "Too many combined reply and caller routes");

  // Absent links only widen this set. The issuance condition is useful
  // for a possible example, never a reason to discard a path in a proof.
  const issued=or(edges.map(e=>and([e.transfer,or(e.sends)])));
  const common=and([a.domain,b.domain,c.domain,d.domain,
    link(a.vars,b.vars,k=>saved(k)||start(k)),link(a.vars,c.vars,k=>input(k)||start(k)),link(a.vars,d.vars,start),
    or(edges.map(e=>e.transfer)),or(d.routes.map(r=>and([r.when,link(c.vars,r.updates,saved)])))]);
  const project=(side,r,key,type)=>{
    requireThat(r.views?.shape[key]===type && r.views.fields[key],"Incomplete scalar view "+key);
    return rename(r.views.fields[key],side.index);
  };
  const paths=[];
  const values=(side,r)=>fields.map(({path,type})=>project(side,r,path,type));
  for (const x of a.routes) for (const y of c.routes) {
    const direct=values(a,x),lookup=values(c,y);
    const equal=direct.map((v,i)=>eq(v,lookup[i]));
    paths.push({when:and([x.when,y.when]),directTag:x.to,direct,lookup,equal,all:and(equal)});
  }
  const some=f=>or(paths.map(s=>and([s.when,f(s)])));
  return {a,b,c,d,common,issued,some};
}

export function interventionScript(p,plan,q,event,fields,{target,tests}) {
  const {a,b,d,common,issued,some}=interventionProblem(p,plan,q,event,fields);
  const h=d.h;
  const answers=[and([issued,some(()=>"true")]),some(s=>not(s.all)),some(s=>s.all)];
  for (const i of fields.keys()) answers.push(some(s=>not(s.equal[i])),some(s=>s.equal[i]));

  // The proposed facts come from changing one field or the caller clock.
  // Necessity ranges over every terminal pair. Sufficiency is narrower
  // and conditional on one direct display value seen in the example.
  if (tests.length) {
    requireThat(tests.length<=maxTerms,"Too many proposed caller conditions");
    const t=target && displayChange(plan,fields,target);
    requireThat(!target || t,"Missing public value in the display plan");
    const facts=tests.map(({key,other,equal,later,field,op,value})=>{
      if (field) {
        const receipt=field==="receipt" || field.startsWith("receipt.");
        const side=receipt?a:d,k=receipt?"input"+field.slice(7):field;
        const type=side.h.shape[k];
        requireThat(plain(k) && (input(k) || start(k)) && side.vars[k] && scalars.has(type),
          "Missing scalar condition on "+field);
        const v=literal(plan,typeOf(type),value);
        requireThat(v!==undefined && (op==="=" || typeof value==="number" && ["<",">","<=",">="].includes(op)),
          "Unsupported comparison on "+field);
        return "("+op+" "+side.vars[k]+" "+v+")";
      }
      if (typeof later==="boolean") {
        requireThat(d.vars.now && b.vars.now,"Missing decision clock");
        const after="(> "+d.vars.now+" "+b.vars.now+")";
        return later?after:not(after);
      }
      requireThat(comparable(h,key,other) && typeof equal==="boolean","Unmatched caller condition");
      const e=eq(d.vars[key],d.vars[other]);
      return equal?e:not(e);
    });
    const at=f=>and([...facts,some(s=>and([t?eq(s.direct[t.index],t.a):"true",f(s)]))]);
    answers.push(and([issued,at(s=>t?eq(s.lookup[t.index],t.b):not(s.all))]));
    for (const fact of facts) answers.push(and([not(fact),answers[1]]));
    if (t) answers.push(at(s=>not(eq(s.lookup[t.index],t.b))));
  }
  const prefix=interventionPrefix(plan,4);
  const script="; "+plan.digest+"\n; "+JSON.stringify({q,event,target,tests})+
    "\n; 0 direct, 1 loss, 3 caller, 2 read. Independent clocks.\n"+prefix+
    "\n(assert "+common+")\n"+answers.map(query).join("");
  requireThat(script.length<=viewLimits.bytes,"Oversized caller comparison");
  return script;
}

export function interventionAnswers(fields,{target,tests},expected) {
  const n=3+fields.length*2;
  const result=viewFindings(fields,[],expected.slice(0,n));
  const tail=expected.slice(n);
  requireThat(tail.length===(tests.length?1+tests.length+Number(!!target):0) &&
    tail.every(r=>r==="sat" || r==="unsat"),"Missing caller comparisons");
  if (!tests.length) return result;
  if (tail[0]!=="sat") throw new RequestMismatch("The solver excluded the observed change");
  const needed=tests.filter((_,i)=>tail[i+1]==="unsat");
  return {...result,needed,...(target && needed.length===tests.length && tail.at(-1)==="unsat" && {forced:target})};
}

export function proveIntervention(p,plan,q,event,fields,proposal,dir,index) {
  const script=interventionScript(p,plan,q,event,fields,proposal);
  const proof={digest:hash(script),expected:solve(script,viewLimits).split("\n")};
  const answer=interventionAnswers(fields,proposal,proof.expected);
  if (dir) {
    proof.file="receipt-intervention-"+index+".smt2";
    writeFileSync(join(dir,proof.file),script,{flag:"wx"});
  }
  return {...answer,proof};
}
