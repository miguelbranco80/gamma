// Matching names pose a question. They never constrain an external service.
// What must the reply contain to take this exit? What was actually sent?
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEffects,CoverageError} from "./decision-coverage.mjs";
import {inductRelations,inductionPlan,relationCertificate} from "./induction.mjs";
import {guardCoverage} from "./guard-evidence.mjs";
import {guardPlan} from "./guard-provenance.mjs";
import {cells,guardTerms} from "./guard-terms.mjs";
import {and,invariant,numeric,or,tagSlot} from "./induction-logic.mjs";
import {activePayload} from "./prerequisites.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {coordinates,wire} from "./receipt-origin-model.mjs";
import {freshReplyStates} from "./reply-fifo.mjs";
import {replyInventory} from "./reply-inventory.mjs";
import {query,wrong} from "./reply-result.mjs";
import {rename,solve} from "./source-prefix.mjs";

const limit={fields:32,groups:16,rows:128,steps:512,bytes:4<<20};
const artifact="request-echoes.smt2";
const stamp=({evidence,...r})=>hash(JSON.stringify(r));
const present=(v,f)=>v[f.a] && (typeof f.b!=="string" || v[f.b]) && (!f.plus || v[f.plus]);
const mark=(state,op)=>JSON.stringify([state,op]);
const path=k=>wire(k).split(".").slice(1).join(".");

// Require complete scalar record projections on both sides. Check each
// common field separately. A wrapper or suffix alone is not a match.
function select(plan,p) {
  checkEffects(plan);
  freshReplyStates(plan,p);
  const {inputs}=replyInventory(plan,p);
  const groups=new Map(), entries=[];
  let header="; Fresh read requests in "+plan.digest+"\n"+plan.smt,n=0;
  for (const {state,operation,mode,handling,tag,event} of inputs) {
    if (mode!=="read" || handling!=="on") continue;
    const op=p.layout.operations[operation],reply=op.replies[tag];
    if (op.payload?.[0]==="record" && !Object.keys(op.payload[1]).length) continue;
    if (reply===null || !plan.replySchema.pending.some(([t,k])=>t===state && k===operation)) continue;
    const h=plan.handlers.find(x=>x.from===state && x.event===event);
    const batches=plan.handlers.flatMap(x=>x.routes.filter(r=>r.to===state)
      .map(r=>r.sends.filter(s=>s.operation===operation)));
    const sent=batches.flat();
    const args=coordinates(p.layout,op.payload,"sent",sent[0].shape);
    const values=coordinates(p.layout,reply,"input",h.shape);
    requireThat(sent.every(s=>s.when && s.kind==="read" && same(args,coordinates(p.layout,op.payload,"sent",s.shape)) &&
      args.every(f=>s.fields[f.key])) && values.every(f=>h.vars[f.key]),"Incomplete read or reply");
    const label=mark(state,operation);
    for (const {key,type} of args) {
      const field=path(key);
      const result=values.find(v=>field && v.type===type && path(v.key)===field);
      if (!result) continue;
      if (!groups.has(label)) {
        const live="echoLive"+groups.size;
        header+="; "+live+" bounds "+operation+" in "+state+"\n(declare-const "+live+" Int)\n";
        groups.set(label,{state,operation,live,batch:Math.max(...batches.map(b=>b.length)),fields:new Map()});
      }
      const {fields}=groups.get(label);
      if (!fields.has(key)) {
        const id="echoField"+n++;
        header+="; "+id+" = "+operation+" "+key+" in "+state+"\n"+
          "(declare-const "+id+" "+(type==="Bool"?"Bool":"Int")+")\n";
        fields.set(key,{id,type});
      }
      entries.push({h,label,field,type,requested:fields.get(key).id,reply:h.vars[result.key],
        lines:[...new Set(sent.map(s=>s.line))]});
    }
  }
  requireThat(n<=limit.fields && groups.size<=limit.groups,"Too many request fields");
  return {groups,entries,header};
}

// Unmarked histories cover every issue site. Select *any* request, even
// a second issue on the same exit. Stays can retain the old request.
// A matching reply on a stay would need a distinct live attempt to retire.
// Entry cancels all earlier requests. Replies never pass FIFO validation.
function model(plan,{header,groups}) {
  const states=new Map(),steps=[];
  for (const {tag,shape,slots,terminal} of plan.states) {
    function add(label,fields=new Map()) {
      const terms=Object.entries({...plan.context,...shape});
      for (const {id,type} of fields.values()) terms.push([id,type]);
      requireThat(terms.length<=64,"Too many stored scalar fields");
      const facts=[];
      if (!terminal) for (const [i,[a,t]] of terms.entries())
        for (const [b,u] of terms.slice(0,i)) if (t===u)
          for (const op of ["==","!="]) facts.push({a,op,b});
      for (const {state,live:a,batch:b} of groups.values()) if (state===tag) {
        facts.push({a,op:"<=",b:1});
        // The largest issue batch is a guess, never a request limit.
        // A stored total may account for the replies already consumed.
        if (b>1) {
          facts.push({a,op:"<=",b});
          for (const [plus,t] of Object.entries(shape)) if (numeric(t)) facts.push({a,plus,op:"<=",b});
        }
      }
      if (!terminal) for (const [a,t] of Object.entries(slots??{})) if (t==="Bool" && tagSlot(a) &&
          a.indexOf("#")===a.lastIndexOf("#") && plan.handlers.every(h=>h.from!==tag || h.vars[a]))
        for (const b of [false,true]) facts.push({a,op:"==",b});
      states.set(label,{tag:label,excluded:true,facts});
    }
    add(tag);
    for (const [label,g] of groups) if (g.state===tag) add(label,g.fields);
  }
  for (const h of plan.handlers) for (const r of h.routes) {
    function step(from,to,extra="true",fields=new Map(),sent) {
      const pre={...h.vars},post={...r.updates},guards=[h.domain,r.when,extra];
      // Counts are upper bounds on pending plus dispatched attempts. A
      // reply uses one. Keeping the selected attempt on that same stay
      // requires a distinct sibling. Other cancellations can only reduce
      // the count. Entry retires all old requests before new sends.
      for (const [label,{operation,state,live}] of groups) {
        const take=Number(h.event?.startsWith(operation+"::")??false);
        if (state===h.from) {
          pre[live]=live;
          guards.push("(>= "+live+" "+(take+Number(from===label))+")");
        }
        if (state===r.to) {
          const kept=r.entered?"0":take?"(- "+live+" 1)":live;
          const add=r.sends.filter(s=>s.operation===operation).map(s=>"(ite "+s.when+" 1 0)");
          post[live]=add.length?"(+ "+kept+" "+add.join(" ")+")":kept;
        }
      }
      for (const k of Object.keys(plan.context)) post[k]=h.vars[k];
      for (const [key,{id}] of fields) {
        pre[id]=id;
        post[id]=sent?sent.fields[key]:id;
      }
      requireThat(steps.length<limit.steps && h.domain && r.when && extra &&
        (states.get(from)?.facts??[]).every(f=>present(pre,f)),"Incomplete read step");
      steps.push({id:"echoStep"+steps.length,h:{...h,from},r:{...r,to},pre,post,guard:and(guards)});
    }
    step(h.from,r.to);
    for (const s of r.sends) {
      const label=mark(r.to,s.operation);
      if (groups.has(label)) step(h.from,label,s.when,groups.get(label).fields,s);
    }
    if (!r.entered) for (const [label,g] of groups) if (g.state===h.from) step(label,label,"true",g.fields);
  }
  return {header,states,steps,operations:[],rules:[]};
}

// The handler implications above need no cooperation from the service.
// Separately check an actual compiled reply guard on the marked request.
// No guard assertion is assumed during the induction or on any other exit.
function admissions(compiler,file,plan,p,{groups,entries}) {
  const byHandler=new Map();
  let header="";
  if (!(p.layout.rules??[]).some(r=>r.reply)) return {header,byHandler};
  const raw=guardPlan(compiler,[file,file]);
  requireThat(hash(raw.before)===plan.digest && raw.before===raw.after,"Different echo guard build");
  guardCoverage([p,p],raw.checks);
  const strings=[...new Set([...plan.strings,...raw.checks.flatMap(c=>c.query?.strings??[])])];
  for (const {h,label} of entries) {
    if (byHandler.has(h)) continue;
    const q=raw.checks.find(c=>c.reply && h.event===c.operation+"::"+c.reply)?.query;
    if (!q || q.queue || q.joins?.length) continue;
    const shape=Object.fromEntries(Object.entries(h.shape).filter(([k])=>k==="input" || k.startsWith("input.")));
    const fields=new Map([...cells("reply.value",shape,h.vars),...cells("context",plan.context,h.vars)]);
    for (const [k,{id,type}] of groups.get(label).fields) fields.set("request."+path(k),{type,term:id});
    const suffix="_echo"+byHandler.size;
    const local=term=>rename(term,suffix).replace(/\b(oldTyped|oldAccepts|newAccepts)\b/g,name=>name+suffix);
    const part=guardTerms(q,fields,strings,128,local);
    header+=part.header;
    byHandler.set(h,part.condition);
  }
  return {header,byHandler};
}

// Compare two decisions with the same clock, saved state, context and
// all other reply fields. Inactive slots are arbitrary on either side.
// A different value may still be stored, used later or forwarded.
const twin=term=>rename(term,"other");
function switches(h,r,reply) {
  const shared=[];
  for (const [k,v] of Object.entries(h.vars)) if (v!==reply) {
    const equal="(= "+v+" "+twin(v)+")";
    if (!k.includes("#")) shared.push(equal);
    else if (k.split(".").every(p=>!p.startsWith("#") || /^#(Some|Ok|Err|isSome|isOk|is_\w+|as_\w+)$/.test(p))) {
      const active=activePayload(h.vars,[k],"true");
      shared.push("(=> "+and([active,twin(active)])+" "+equal+")");
    }
  }
  const other=or(h.routes.filter(x=>x!==r).map(x=>twin(x.when)));
  return and([twin(h.domain),...shared,other]);
}

function classify(rows,expected) {
  requireThat(same(expected.slice(0,2),["sat","unsat"]) &&
    expected.every(x=>x==="sat" || x==="unsat"),"Unconfirmed echo induction");
  let i=2;
  const ruledOut=()=>expected[i++]==="unsat";
  const result=rows.map(({requires,result,admission,exitChange,...r})=>{
    const noEcho=ruledOut(),mustEcho=ruledOut();
    if (r.paired) r.exitChange=ruledOut()?(noEcho && mustEcho?"unreachable":"excluded"):"open";
    const needs=r.candidates.filter(ruledOut);
    if (!mustEcho && needs.length) r.requires=needs[0];
    r.result=noEcho?(mustEcho?"unreachable":"different"):mustEcho?"same":r.requires?"onlyIfEqual":"open";
    if (r.guarded) {
      const blocked=ruledOut(),same=ruledOut();
      r.admission=blocked?"unreachable":same?"same":"open";
    }
    return r;
  });
  requireThat(i===expected.length,"Incomplete echo answers");
  return result;
}

// Keep all the obligations in one file. A satisfiable abstraction alone
// never establishes a real example. Only an unsatisfiable negation proves
// an equality, a difference or a necessary condition for an echo.
function prove(plan,selected,guards,out) {
  const m=model(plan,selected),{stats,proof}=inductRelations(m);
  const base=relationCertificate(m);
  requireThat(base.startsWith(m.header) && proof.digest===hash(base),"Changed echo induction");
  let script=m.header+"(push 1)\n"+base.slice(m.header.length)+"(pop 1)\n"+guards.header;
  const paired=plan.smt.split("\n").every(line=>!line || /^\((declare-const x\d+|define-fun t\d+) /.test(line));
  if (paired) script+=twin(plan.smt);
  const rows=[];
  for (const {h,label,field,type,requested,reply,lines} of selected.entries) {
    const state=m.states.get(label);
    const names=Object.keys(h.shape).filter(k=>h.shape[k]===type &&
      (k==="saved" || k.startsWith("saved.") || k.startsWith("start.")));
    const vars={...h.vars};
    for (const {live} of selected.groups.values()) vars[live]=live;
    for (const {id} of selected.groups.get(label).fields.values()) vars[id]=id;
    requireThat(state.facts.every(f=>present(vars,f)),"Missing reply coordinate");
    const known=k=>state.facts.some(f=>f.a===requested && f.op==="==" && f.b===k);
    const source=names.find(k=>k.startsWith("start.") && known(k))??names.find(known);
    for (const [route,r] of h.routes.entries()) {
      requireThat(rows.length<limit.rows,"Too many echo checks");
      const guard=guards.byHandler.get(h);
      const enabled=and([invariant(state,vars),h.domain,r.when,"(>= "+selected.groups.get(label).live+" 1)"]);
      const id="echoExit"+rows.length;
      script+="; "+h.from+" on "+h.event+" -> "+r.to+" L"+r.line+" / "+field+"\n"+
        "(define-fun "+id+" () Bool "+enabled+")\n"+
        query(and([id,"(= "+requested+" "+reply+")"]))+query(and([id,wrong(requested,reply)]));
      if (paired) script+="; can this field alone change the exit?\n"+query(and([id,switches(h,r,reply)]));
      const candidates=source?names.filter(k=>k!==source):[];
      for (const k of candidates) script+="; issued "+source+" and requires "+k+"?\n"+
        query(and([id,or([wrong(requested,vars[source]),wrong(reply,vars[k])])]));
      if (guard) script+="; with the compiled reply check\n"+
        query(and([id,guard]))+query(and([id,guard,wrong(requested,reply)]));
      rows.push({from:h.from,event:h.event,to:r.to,route,line:r.line,entered:r.entered,lines,field,candidates,paired,
        ...(source && {source}),...(guard && {guarded:true})});
    }
  }
  const expected=solve(script,limit).split("\n");
  const results=classify(rows,expected);
  const evidence={solver:proof.solver,digest:hash(script),expected};
  if (out) {
    writeFileSync(join(out,artifact),script,{flag:"wx"});
    evidence.file=artifact;
  }
  return {rows:results,stats,proof:evidence};
}

export async function requestEchoes(compiler,file,digest,out) {
  const report={digest,limit,
    scope:"One matching field of an actual read and its accepted reply, on the indicated fresh handler exit. No assumption that a service echoes the field, no reachability claim and no upgrades."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    if (!plan.replySchema.operations.some(o=>o.mode==="read")) return;
    const p=await enforcedProgram(compiler,file);
    report.digest=plan.digest;
    requireThat(!plan.gaps.length && !p.machine.local && !p.machine.keyedReplies?.size,
      "Need complete standalone read decisions");
    const selected=select(plan,p);
    if (!selected.entries.length) return;
    const guards=admissions(compiler,file,plan,p,selected);
    Object.assign(report,prove(plan,selected,guards,out),{status:"analyzed"});
    report.evidence=stamp(report);
  } catch (error) {
    report.status=error instanceof CoverageError?"disagreement":"unverified";
    report.error=error.message.slice(0,200);
  }
  return report;
}

export function checkedEchoes(report,digest,out) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    const {rows,proof}=report;
    if (!rows.length || rows.length>limit.rows || !/^[0-9a-f]{64}$/.test(proof.digest) ||
        !same(rows,classify(rows,proof.expected)) ||
        out && (proof.file!==artifact || hash(readFileSync(join(out,artifact)))!==proof.digest)) return [];
    return rows;
  } catch {return [];}
}

// Rejecting a mismatched reply can be precisely the intended behavior.
// Show only exits where two independently proven coordinates explain
// what is sent and what the exit requires. Never infer an owner policy.
export function echoLines(report,digest) {
  const checked=checkedEchoes(report,digest);
  const named=checked.filter(r=>r.source && r.requires);
  const rows=Map.groupBy(named,r=>JSON.stringify([r.from,r.event,r.field,r.source,r.requires,r.result,r.admission]));
  // Show branch independence only across different destinations. An
  // unconditional stay can still store a reply for a later decision.
  const fixed=[];
  for (const group of Map.groupBy(checked,r=>JSON.stringify([r.from,r.event,r.field])).values()) {
    if (new Set(group.map(r=>r.to)).size>1 &&
        group.every(r=>r.result==="open" && !r.guarded && r.exitChange==="excluded")) fixed.push(group[0]);
  }
  const impossible=checked.filter(r=>r.result==="unreachable");
  if (!rows.size && !fixed.length && !impossible.length) return [];
  const lines=["Comparing read requests with replies · Conditional on successful decisions."];
  for (const group of rows.values()) {
    const [r]=group;
    const exits=group.map(x=>(x.entered?"enter ":"stay ")+x.to+" at L"+x.line);
    const implication=r.result==="different"?"The reply must differ from the request on this field.":
      "A matching reply requires "+r.source+" and "+r.requires+" to have the same value.";
    const guard=r.admission==="unreachable"?" The compiled reply check rules out these exits.":
      r.admission==="same"?" The compiled reply check requires a match.":"";
    lines.push("  "+r.from+" on "+r.event+" → "+exits.join(", ")+".",
      "    The requested "+r.field+" equals "+r.source+". The returned "+r.field+" must equal "+r.requires+". "+
      implication+guard);
  }
  for (const group of Map.groupBy(impossible,r=>JSON.stringify([r.from,r.event])).values()) {
    const [r]=group;
    const exits=[...new Set(group.map(x=>(x.entered?"enter ":"stay ")+x.to+" at L"+x.line))];
    lines.push("  "+r.from+" on "+r.event+" · A fresh instance cannot take "+
      exits.join(" or ")+" on this reply.");
  }
  for (const group of Map.groupBy(fixed,r=>JSON.stringify([r.from,r.event])).values()) {
    const [r]=group;
    const fields=group.map(g=>g.field).join(" or ");
    lines.push("  "+r.from+" on "+r.event+" · Changing only "+fields+" cannot select a different exit.");
  }
  if (fixed.length) lines.push("  Same state and clock, one field at a time. Stored or sent values may still differ.");
  lines.push("  No service promise or actual reachability follows from this check.");
  return lines;
}

// The short report already has a concrete mismatch. Name the two
// source coordinates only if every way of reaching the same destination
// on that reply requires this difference. One sample is insufficient.
export function echoForAnswer(e,row,f) {
  const digest=e?.currentExecutions?.program?.digest;
  if (!digest || digest!==e.currentAnswers?.digest || digest!==e.currentInduction?.digest ||
      e.currentExecutions.program.ignoredEnforcements || f.comparison!=="different" ||
      f.request!==f.answer || !f.request) return;
  const paths=checkedEchoes(e.requestEchoes,digest).filter(r=>
    r.from===row.state && r.event===row.event && r.to===row.to && r.field===f.request);
  const [first]=paths;
  if (!first?.source || !first.requires || !Array.isArray(row.lines) ||
      !same([...new Set(paths.map(p=>p.line))].sort(),[...new Set(row.lines)].sort()) ||
      paths.some(r=>r.result!=="different" || r.source!==first.source || r.requires!==first.requires ||
        r.admission==="unreachable" || r.admission==="same")) return;
  return "sent "+f.request+" = "+first.source+". Requires a different "+f.request+" = "+first.requires+".";
}
