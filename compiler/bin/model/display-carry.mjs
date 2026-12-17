// Mark the payload of one fresh request. Its entry replaces any older
// work. A caller must stutter or stay, and every matching reply must
// leave for a terminal. Nothing from the example search is a premise.
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { enforcedProgram } from "./compare-rules.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { and,numeric,or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash,methodOf,requireThat,same } from "./load.mjs";
import { observingInputs } from "./receipt-run.mjs";
import { checkCommands,RequestMismatch } from "./replay-commands.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { inputsFor,valid } from "./source-inputs.mjs";
import { prefixLimits,proposals,solve } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";
import { handoff,retired } from "./write-observer.mjs";

const bounds={...prefixLimits,steps:8,paths:12,perGoal:4,assignments:8,rows:8,events:16,stores:32};
const kind=t=>numeric(t) ? "number" : t==="String" ? "string" : t==="Bool" ? "boolean" : undefined;
const path=(prefix,parts)=>[prefix,...parts].join(".");
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";
const different=(a,b)=>{
  requireThat(a && b,"Missing scalar assignment");
  return "(distinct "+a+" "+b+")";
};
const signature=(digest,proof,claim,samples)=>hash(JSON.stringify([digest,proof,claim,samples]));

function* candidates(plan) {
  const sends=plan.handlers.flatMap(h=>h.routes.flatMap(r=>r.sends.map(s=>({h,r,s}))));
  for (const [operation,issues] of Map.groupBy(sends,x=>x.s.operation)) {
    const {r:{to:state},s}=issues[0];
    if (plan.states.find(t=>t.tag===state)?.terminal) continue;
    for (const copy of plan.viewCopies.filter(c=>c.state===state && c.variant===null)) {
      const stored=path("saved",copy.from);
      const type=kind(plan.states.find(t=>t.tag===state)?.shape[stored]);
      if (!type) continue;
      for (const [source,t] of Object.entries(s.shape)) if (kind(t)===type)
        yield {operation,issues,copy,stored,source,type};
    }
  }
}

function reading(plan,copy,state,type) {
  const match=c=>c.state===state && c.view===copy.view && same(c.to,copy.to);
  const rows=[...plan.viewCopies.filter(match),...plan.viewConstants.filter(match)];
  const [r]=rows;
  requireThat(rows.length===1,"Missing or ambiguous direct read in "+state);
  const ref={state,line:r.line};
  if (Object.hasOwn(r,"value")) {
    requireThat(typeof r.value===type && (type!=="number" || Number.isSafeInteger(r.value)),"Invalid view literal");
    return {...ref,value:r.value};
  }
  const stored=path("saved",r.from);
  requireThat(r.variant===null && kind(plan.states.find(t=>t.tag===state).shape[stored])===type,
    "Conditional or incompatible copy in "+state);
  return {...ref,stored};
}

// Source names never become solver terms. String atoms share the
// compiler's table, extended only for new literals or example inputs.
function atom(strings,value) {
  if (typeof value==="string") {
    if (!strings.includes(value)) strings.push(value);
    return String(strings.indexOf(value));
  }
  return value<0 ? "(- "+(-value)+")" : String(value);
}

function certify(plan,p,{operation,issues,copy,stored,source,type}) {
  const {machine:m,layout}=p;
  const {state,view,line}=copy, field=path(view,copy.to);
  requireThat(!plan.gaps.length && plan.snapshots===null,"Incomplete projection or potentially partial snapshot read");
  requireThat(!m.local && !m.keyedReplies?.size && !m.protocol.guarded && !layout.rules?.length &&
    !m.inputs.timers.size && !plan.timers.length && Object.values(m.source.states).every(s=>!s.defer.length && !s.timer),
    "Local, keyed, guarded, timed or deferred work");
  const entries=plan.handlers.flatMap(h=>h.routes.map(r=>({h,r})));
  requireThat(entries.every(({h,r})=>!h.ambient.bind && !h.ambient.cancel && !r.localReplies.length &&
    (!r.sends.length || (r.entered && r.sends.length===1 && r.sends[0].when==="true"))),
    "Bound, cancelled, conditional or concurrent request");
  const op=layout.operations[operation], from=m.source.states[state];
  requireThat(from && !m.terminalTags.has(state) && methodOf(operation)===operation &&
    ["read","write"].includes(op?.mode) && typeof p.views[view]==="function","Unsupported waiting state or operation");
  const tags=Object.keys(op.replies), events=tags.map(t=>operation+"::"+t);
  requireThat(tags.includes("TimedOut") && (op.mode!=="write" || tags.includes("UncertainCrash")) &&
    !tags.includes("Expired") && tags.length+plan.callers.length<=bounds.events &&
    same(new Set(events),new Set([...m.inputs.replies].filter(k=>k.startsWith(operation+"::")))) &&
    same(m.inputs.events,new Set(plan.callers)) && same(m.inputs.events,new Set(Object.keys(layout.events))),
    "Incomplete or oversized event alphabet");
  const handlers=plan.handlers.filter(h=>h.from===state);
  requireThat(same(handlers.map(h=>h.event).sort(),Object.keys(from.on).sort()) &&
    handlers.every(h=>from.on[h.event]===h.line && (events.includes(h.event) || m.inputs.events.has(h.event))),
    "Different handlers for waiting state");
  requireThat(reading(plan,copy,state,type).stored===stored &&
    entries.filter(({r})=>r.to===state && r.entered).length===issues.length &&
    issues.every(({r,s})=>r.entered && r.to===state && s.kind===op.mode && !("safeUntil" in s) && kind(s.shape[source])===type),
    "Another entry, destination or request mode");

  const claim={operation,state,view,field,line,stored,source,type,issues:[],callers:[],replies:[]};
  const strings=[...plan.strings], wrong=[], possible=[];
  for (const {h,r,s} of issues) {
    requireThat(h.domain && h.valid && r.when,"Incomplete launch");
    claim.issues.push({from:h.from,event:h.event,line:s.line,assignment:r.line});
    possible.push(and([h.domain,h.valid,r.when]));
    wrong.push(and([h.domain,r.when,different(s.fields[source],r.updates[stored])]));
  }
  // An ignored caller leaves the entire state and queue alone. A
  // handled caller may change other fields, even on repeated stays.
  for (const event of [...plan.callers,...events]) {
    const h=handlers.find(h=>h.event===event), caller=m.inputs.events.has(event);
    if (!h && caller) { claim.callers.push({event,ignored:true}); continue; }
    requireThat(h?.domain && h.routes.length && h.vars[stored] && h.routes.every(r=>r.when && !r.sends.length),
      "Missing handler or replacement work on "+event);
    wrong.push(and([h.domain,"(not "+or(h.routes.map(r=>r.when))+")"]));
    const exits=[];
    const row=caller ? {event,ignored:false,exits} : {tag:event.split("::")[1],exits};
    (caller ? claim.callers : claim.replies).push(row);
    for (const r of h.routes) {
      requireThat(caller ? !r.entered && r.to===state :
        r.entered && m.terminalTags.has(r.to) && plan.states.find(t=>t.tag===r.to)?.terminal,
        "Caller exits or reply does not finish on "+event);
      const read=reading(plan,copy,r.to,type);
      if (!exits.length && read.value!==undefined) row.value=read.value;
      exits.push({...read,assignment:r.line});
      const expected=row.value===undefined ? h.vars[stored] : atom(strings,row.value);
      const actual=read.stored ? r.updates[read.stored] : atom(strings,read.value);
      wrong.push(and([h.domain,r.when,different(actual,expected)]));
    }
  }
  const script=plan.smt+"; "+operation+" "+source+" -> "+state+" "+stored+" -> "+field+"\n"+
    "; Possible issue, then any conflicting issue, uncovered case, changed stay or wrong reply?\n"+
    query(or(possible))+query(or(wrong));
  requireThat(solve(script,bounds)==="sat\nunsat","Could not certify every issue, stay and reply");
  return {claim,script};
}

// Use validated generated decisions to obtain two different issued
// values. Every reply starts from the same prefix and caller sequence.
function example(p,claim,steps,gaps) {
  let frame;
  const prefix=[], callers=[], replies=[];
  function apply(input,to,ignored=false) {
    requireThat(input && valid(p,input),"No validated input");
    const next=decision(p,frame,input);
    requireThat(next.frame && next.steps.length===1 && !next.steps[0].deferred && next.steps[0].ignored===ignored &&
      next.frame.state.tag===to,"Different decision");
    frame=next.frame;
  }
  for (const step of steps) {
    requireThat((frame?.state.tag??null)===step.from,"Different prefix");
    const input=inputsFor(p,step,frame,gaps).find(i=>valid(p,i));
    apply(input,step.to);
    prefix.push(input);
  }
  const [c]=frame.pending;
  requireThat(frame.state.tag===claim.state && frame.pending.length===1 && c.kind===claim.operation,"No isolated request");
  const value=observed({sent:c.payload},claim.source);
  requireThat(typeof value===claim.type,"No issued scalar");
  const pick=event=>inputsFor(p,{event,fields:{now:frame.now}},frame,gaps).find(i=>valid(p,i));
  for (const {event,ignored} of claim.callers) {
    const input=pick(event);
    apply(input,claim.state,ignored);
    callers.push(input);
  }
  for (const {tag,exits} of claim.replies) {
    const kind=c.kind+"::"+tag, attemptId=c.attemptId;
    const input=tag==="UncertainCrash" ?
      {atMs:frame.now,event:{kind,attemptId,claimGen:1,payload:{attemptId}}} : pick(kind);
    requireThat(input && valid(p,input),"No example of "+kind);
    const next=decision(p,frame,input);
    requireThat(exits.some(e=>e.state===next.frame?.state.tag),"Different terminal");
    replies.push(input);
  }
  return {prefix,callers,replies,value};
}

function examples(plan,p,job,claim) {
  const samples=[],gaps=new Set();
  for (let i=0;i<2;i++) {
    const strings=[...plan.strings];
    const targets=job.issues.map(({h,r,s})=>({h,r:i ?
      {...r,when:and([r.when,different(s.fields[claim.source],atom(strings,samples[0].value))])} : r}));
    for (const {steps} of proposals({...plan,strings},targets,{explored:{assignments:0}},gaps,bounds)) {
      try {
        const sample=example(p,claim,steps,gaps);
        if (i && samples[0].value===sample.value) continue;
        samples.push(sample);
        break;
      } catch (e) { gaps.add(e.message.slice(0,80)); }
    }
    requireThat(samples.length>i,"Need two different requests with all replies · "+[...gaps].join(", "));
  }
  return samples;
}

function confirm(ok,error) { if (!ok) throw new RequestMismatch(error); }

// Read the envelope only after commit. Observe the actual adapter
// argument, including its attempt and generation, before settling it.
// For uncertainty close the file and let another boot recover the row.
export async function replayCarry(p,fresh,claim,{prefix,callers,value},reply) {
  const crash=reply.event.kind.endsWith("::UncertainCrash");
  const dir=crash && mkdtempSync(join(tmpdir(),"gamma-carry-"));
  const witness={states:[],reboots:[],reclaims:[],...(dir && {dbPath:join(dir,"run.db")})};
  const inputs=[],machine=observingInputs(fresh.machine,inputs);
  try {
    return await scriptedRun({...fresh,machine},async run=>{
      const issued=[],reads=[];
      let frame;
      async function step(input) {
        const next=decision(p,frame,input);
        await commitStep(run,{input,...next});
        const rows=checkCommands(run,issued,next);
        frame=next.frame;
        confirm(same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context) &&
          same(inputs.at(-1),input) && !run.store.db.isTransaction,"Different SQLite state, input or context");
        return rows;
      }
      function read(phase,expected,ref) {
        const state=run.state(), result=fresh.views[claim.view](state);
        const shown=observed({[claim.view]:result},claim.field);
        confirm(state.tag===ref?.state && shown===expected &&
          (!ref.stored || observed({saved:state.value},ref.stored)===shown) &&
          (ref.value===undefined || ref.value===shown),"Public read or saved value disagrees on "+phase);
        reads.push({phase,state:state.tag,shown});
      }
      let rows;
      for (const input of prefix) rows=await step(input);
      const [c]=frame.pending, live=rows.filter(r=>["Pending","Dispatched"].includes(r.status));
      confirm(frame.pending.length===1 && c.kind===claim.operation && live.length===1 &&
        live[0].status==="Pending" && live[0].attemptId===c.attemptId &&
        observed({sent:live[0].payload},claim.source)===value,"Missing pending scalar");
      read("Pending",value,claim);
      const owner=run.store.bootId;
      await run.claim([{kind:c.kind,attemptId:c.attemptId,claimGen:1}]);
      checkCommands(run,issued,{queued:[]});
      const sent=await handoff(run,c,frame.now,1);
      read("Dispatched",value,claim);
      for (const [i,input] of callers.entries()) {
        const before=run.state();
        await step(input);
        const {event,ignored}=claim.callers[i];
        confirm(input.event.kind===event && run.store.ownsClaim(sent.call) &&
          (!ignored || same(before,run.state())),"Different caller or retired request");
        read(event,value,claim);
      }
      const n=run.calls.length;
      rows=await step(reply);
      retired(run,c,sent,"Settled");
      const row=claim.replies.find(r=>c.kind+"::"+r.tag===reply.event.kind);
      confirm(row && machine.terminalTags.has(frame.state.tag) && !frame.pending.length && run.calls.length===n &&
        !rows.some(r=>["Pending","Dispatched"].includes(r.status)) && witness.reboots.length===Number(crash) &&
        (owner!==run.store.bootId)===crash && same(inputs,[...prefix,...callers,reply]),"Different settlement or restart");
      read(row.tag,row.value??value,row.exits.find(r=>r.state===frame.state.tag));
      return {reply,pending:live[0],call:sent.call,reads,reboots:witness.reboots};
    },{witness});
  } finally { if (dir) rmSync(dir,{recursive:true,force:true}); }
}

export async function displayCarry(compiler,file,digest,out) {
  const rows=[],explored={stores:0};
  const report={status:"analyzed",rows,bounds,explored,
    scope:"On a fresh instance, successful reads from the isolated issue through any caller stays or ignores and after each committed matching reply.",
    limits:"Trust the compiler, Z3 and standard entry, stay and settlement semantics. SQLite examples use simulated replies and clocks. No upgrades, delivery guarantee, recipient behavior or business intent."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    report.digest=plan.digest;
    requireThat(Array.isArray(plan.viewCopies) && Array.isArray(plan.viewConstants),"Missing lexical view inventory");
    let p,fresh;
    for (const job of candidates(plan)) {
      if (rows.length>=bounds.rows) { report.truncated=true; break; }
      p??=await enforcedProgram(compiler,file);
      requireThat(p.info.digest===plan.digest,"Changed build before request analysis");
      const row={status:"open",operation:job.operation,source:job.source,field:path(job.copy.view,job.copy.to)};
      rows.push(row);
      try {
        const {claim,script}=certify(plan,p,job);
        requireThat(explored.stores+2*claim.replies.length<=bounds.stores,"SQLite example limit");
        const samples=examples(plan,p,job,claim);
        fresh??=await program(compiler,file,p);
        for (const sample of samples) {
          sample.runs=[];
          for (const reply of sample.replies) {
            explored.stores++;
            sample.runs.push(await replayCarry(p,fresh,claim,sample,reply));
          }
          delete sample.replies;
        }
        const proof={digest:hash(script),expected:["sat","unsat"]};
        proof.evidence=signature(plan.digest,proof.digest,claim,samples);
        if (out) {
          proof.file="display-carry-"+(rows.length-1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        Object.assign(row,{status:"proved",claim,samples,proof});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason=e.message.slice(0,180);
      }
    }
    if (!rows.length) return;
  } catch (e) {
    report.status=e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error=e.message.slice(0,180);
    for (const row of rows) row.status="open";
  }
  return report;
}

export function carryLines(report,digest,brief=false) {
  if (!digest || report?.digest!==digest) return [];
  if (report.status==="disagreement") return ["Display replay disagreed · "+report.error];
  if (report.status!=="analyzed") return [];
  const lines=[];
  for (const {status,claim:c,samples,proof} of report.rows) {
    if (status!=="proved" || !proof?.digest || !same(proof.expected,["sat","unsat"]) ||
        samples?.length!==2 || samples[0].value===samples[1].value ||
        proof.evidence!==signature(digest,proof.digest,c,samples)) continue;
    const changes=Map.groupBy(c.replies.filter(r=>r.value!==undefined),r=>r.value);
    const exceptions=[...changes].map(([v,rs])=>rs.map(r=>r.tag).join("/")+" → "+JSON.stringify(v));
    const name=c.operation+c.source.slice(4);
    const line="Proved · On successful reads, "+c.field+" = "+name+" while waiting and after replies"+
      (exceptions.length ? " except "+exceptions.join(", ") : "")+".";
    if (brief) {
      if (line.length<=126) return [line];
    } else lines.push(line,"  SQLite · Issued "+samples.map(s=>JSON.stringify(s.value)).join(" and ")+
      ". Exercised "+c.replies.map(r=>r.tag).join(", ")+".");
  }
  return lines;
}
