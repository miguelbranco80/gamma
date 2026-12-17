// A request may pass on every fresh decision even though a well-typed
// restored state could contain an unrelated identifier. Keep the launch
// observation as a fixed value and prove its preservation across *every*
// incoming route. No guard on the deciding requests is a premise.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {checkEarly} from "./early-input-run.mjs";
import {linkedRequest} from "./event-admission.mjs";
import {refusalExamples} from "./event-multiple-refusal.mjs";
import {requestPins} from "./event-requests.mjs";
import {suggestValues,valueAt,valueTerm} from "./event-values.mjs";
import {eventWords} from "./event-words.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {cells} from "./guard-terms.mjs";
import {wordTable} from "./guard-words.mjs";
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {query} from "./reply-result.mjs";
import {solve} from "./source-prefix.mjs";

const no=x=>"(not "+x+")";
const equal=(x,y)=>"(= "+x+" "+y+")";
const limits={bytes:4<<20};

// Suggest only values read directly into a request. For an Option, a
// successful launch must have built Some. A later None needs no payload.
export function launchValues(plan,h) {
  const starts=plan.handlers.filter(k=>k.from===null);
  requireThat(starts.length===1,"Missing unique launch");
  const start=eventWords(plan,starts[0]), [entry]=start.routes;
  const empty={fields:[],joins:[],incoming:[],before:"true",script:"",expected:[]};
  if (start.routes.length!==1 || entry.to!==h.from) return empty;
  const used=new Set(h.routes.flatMap(r=>r.sends.flatMap(s=>Object.values(s.fields))));
  const read=suggestValues(plan,start), fields=[], joined=new Set();
  for (const [field,id] of Object.entries(h.vars)) {
    if (!used.has(id) || !/^saved(?:\.|$)/.test(field)) continue;
    const root=field.match(/^([^#]+)\.#Some(?:\.|$)/)?.[1];
    const present=root && root+".#isSome";
    if (field.includes("#") && (!present || entry.updates[present]!=="true")) continue;
    const type=h.shape[field]??h.slots[field], original=entry.updates[field];
    const value=read(original,type);
    if (!value) continue;
    if (value.word) {
      // A join merely mentioned in the launch may not have run. Use
      // only a direct, stored result and its actual ordered operands.
      if (!start.words?.has(original)) continue;
      joined.add(original);
    }
    fields.push({field,type,value,...present && {present}});
  }
  if (!fields.length) return empty;
  // Include the children of a stored join without treating a different
  // grouping of the same words as having been evaluated at launch.
  for (const [id,x,y] of plan.joins.toReversed()) if (joined.has(id)) {
    if (start.words.has(x)) joined.add(x);
    if (start.words.has(y)) joined.add(y);
  }
  const joins=plan.joins.filter(([id])=>joined.has(id));
  requireThat(joins.length<=32,"Too many retained text operations");
  const terms=fields.map(f=>valueTerm(f.value,f.type,start,plan.strings));
  const initial=and([start.domain,start.valid,entry.when]);
  const link=k=>and(Object.keys(plan.context).map(key=>{
    requireThat(k.vars[key] && start.vars[key] && k.shape[key]===plan.context[key] &&
      start.shape[key]===plan.context[key],"Missing immutable launch field");
    return equal(k.vars[key],start.vars[key]);
  }));
  const invariant=vars=>and(fields.map(({field,present},i)=>{
    const active=present ? vars[present] : "true";
    if (active==="false") return "true";
    requireThat(active && vars[field],"Missing incoming state projection");
    return "(=> "+active+" "+equal(vars[field],terms[i])+")";
  }));
  const incoming=[], errors=[];
  for (const k of plan.handlers) for (const r of k.routes) if (r.to===h.from) {
    requireThat(k.domain && k.valid && r.when && incoming.length<256,"Incomplete or oversized incoming inventory");
    incoming.push({from:k.from,event:k.event,line:r.line});
    errors.push(and([k.domain,k.valid,r.when,link(k),
      k.from===h.from ? invariant(k.vars) : "true",no(invariant(r.updates))]));
  }
  requireThat(incoming.some(k=>k.from===null),"No initial state");
  const script="; Stored launch values when present · "+JSON.stringify(fields)+"\n"+
    "; Incoming routes · "+JSON.stringify(incoming)+"\n"+
    "; Launch possible? Can an incoming decision break preservation?\n"+
    query(initial)+query(and([initial,or(errors)]));
  return {fields,joins,incoming,start,before:and([initial,link(h),invariant(h.vars)]),
    script,expected:["sat","unsat"]};
}

// Keep the actual FIFO position and its own input, even when a later
// replay overwrites the state or retires one of these requests.
function trial(h,launch,parts,sample,strings) {
  const {mask,batch,decision,prior,context,requests:commands}=sample;
  const {input:event,atMs}=batch.order[decision];
  const known=strings.length;
  const selected=i=>!!(mask & (1<<i)), sites=h.routes[0].sends;
  const group=sites.filter((_,i)=>selected(i));
  checkEarly(event.kind===h.event && prior.tag===h.from &&
    same(commands.map(q=>q.kind),group.map(s=>s.operation)),"Different joint admission trial");
  const terms=[requestPins(h,{inputs:[{event,atMs}],prior,context,commands},strings,group).all];
  if (launch.start) {
    const first=sample.inputs[0], vars={start:first.init,now:first.atMs};
    terms.push(requestPins(launch.start,{inputs:[{event:{},atMs:first.atMs}],prior:{},context:first.init},strings).all);
    for (const {field,present,value} of launch.fields) {
      const saved={saved:prior.value};
      if (present && observed(saved,present)===false) continue;
      const x=observed(saved,field);
      checkEarly(x!==undefined && x===valueAt(value,vars),"SQLite changed a retained launch field");
    }
  }
  for (const [i,s] of sites.entries()) {
    if (selected(i)) terms.push(s.when,parts[i].condition);
    else terms.push(no(s.when));
  }
  return "; SQLite mask "+mask+" at decision "+decision+" · additional atoms from "+known+" "+
    JSON.stringify(strings.slice(known))+"\n"+query(and(["source",...terms]));
}

export async function multipleAdmission(plan,p,h,checks,samples,out,number,fresh,maskFor) {
  const [r]=h.routes;
  requireThat(plan.digest && plan.digest===p.info.digest && !plan.gaps.length &&
    h.routes.length===1 && h.valid && h.domain && r.when && r.sends.length>1 &&
    r.sends.every(s=>s.when && ["read","write"].includes(p.layout.operations[s.operation]?.mode)),
    "Need a remote request at each site");
  guardCoverage([p,p],checks,{allRequests:true});
  const context=cells("context",plan.context,h.vars);
  const strings=[...new Set([...plan.strings,...(plan.snapshots?.strings??[]),...checks.flatMap(c=>c.query?.strings??[])])];
  const parts=r.sends.map((s,i)=>linkedRequest(checks,s,context,strings,i));
  requireThat(context.size===Object.keys(plan.context).length && parts.every((q,i)=>
    new Set(q.linked).size===context.size+Object.keys(r.sends[i].shape).length),"Incomplete joint guard inputs");
  const sites=r.sends.map(({operation,line},i)=>({operation,line,linked:parts[i].linked,
    rules:(p.layout.rules??[]).filter(g=>g.operation===operation && !g.reply && !g.from)
      .map(({name,line})=>({name,line}))}));
  const launch=launchValues(plan,h);
  const source=and([h.domain,h.valid,r.when,launch.before]);
  // Refute one active request at a time in the same source valuation.
  // Only its field links are premises. Neither its own type checks nor
  // the acceptance of any sibling can hide that request's rejection.
  const failure=or(parts.map((q,i)=>and([r.sends[i].when,q.denied])));
  const guards=(parts.some(q=>q.joined) ? wordTable(strings) : "")+
    parts.map((q,i)=>"; "+JSON.stringify(sites[i])+"\n"+q.header+
      q.repeated(launch.joins).map(x=>"(assert "+x+")\n").join("")).join("");
  const script=plan.smt+"; "+h.from+" + "+h.event+" L"+h.line+"\n"+
    "; Decision fields · "+JSON.stringify(h.vars)+"\n; Text atoms · "+JSON.stringify(strings)+"\n"+launch.script+guards+
    "(define-fun source () Bool "+source+")\n"+
    "; Any active request? Can an active payload or its context fail validation or a guard?\n"+
    query(and(["source",or(r.sends.map(s=>s.when))]))+query(and(["source",failure]));
  const expected=[...launch.expected,"sat","unsat"];
  const results=solve(script,limits).split("\n");
  requireThat(results.length===expected.length && results.every(a=>a==="sat" || a==="unsat"),
    "Incomplete joint admission check");
  const steady=same(results.slice(0,-2),launch.expected);
  if (!steady || results.at(-1)==="sat") {
    const reason=steady ? "The projection permits a request to fail validation or a guard" :
      "Could not establish the launch values across every incoming route";
    const trials=await refusalExamples({plan,h,strings,guards,parts,sites},p,fresh,maskFor,out,number);
    return {status:trials.refusals.length?"refused":"open",reason,...trials};
  }
  if (results.at(-2)!=="sat") return {status:"open",reason:"No active request in the projection"};
  const examples=[...samples.examples,...(samples.replays??[])];
  requireThat(samples.complete && samples.targets===samples.examples.length &&
    examples.some(e=>e.requests.length>1),"Missing a joint SQLite example");
  const text=script+examples.map(e=>trial(h,launch,parts,e,[...strings])).join("");
  expected.push(...examples.map(()=>"sat"));
  const answers=solve(text,limits).split("\n");
  requireThat(answers.length===expected.length && answers.every(a=>a==="sat" || a==="unsat"),
    "Incomplete joint admission replay");
  checkEarly(same(answers,expected),"SQLite requests disagree with joint admission");
  const proof={digest:hash(text),expected};
  if (out) {
    proof.file="event-admission-"+number+".smt2";
    writeFileSync(join(out,proof.file),text,{flag:"wx"});
  }
  return {status:"proved",sites,fields:launch.fields,incoming:launch.incoming,proof};
}
