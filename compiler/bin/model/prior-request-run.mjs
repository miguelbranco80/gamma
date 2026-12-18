// Search hints come from the projection. The request and context tested
// against the old program come from an ordinary fresh SQLite execution.
// For local calls we stop with a bound Writer and a real waiting address.
import {ContractError} from "../../../runtime/src/index.ts";
import {eventSamples} from "./event-words.mjs";
import {delta} from "./compare.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {decision,commitStep} from "./guided-replay.mjs";
import {same} from "./load.mjs";
import {checkCommands,RequestMismatch} from "./replay-commands.mjs";
import {callerId,callerSnapshot} from "./reply-table-local.mjs";
import {beforeHandoff} from "./scripted-peer.mjs";
import {scriptedRun} from "./scripted-run.mjs";
import {fault,inputsFor,valid} from "./source-inputs.mjs";
import {prefixLimits,proposals} from "./source-prefix.mjs";

const limits={...prefixLimits,paths:6,perGoal:6,assignments:4,decisions:256,stores:18,ms:7000};

export function earlier(p,operation,request,context,queue) {
  try {
    p.machine.protocol.context(context);
    p.machine.protocol.exchange(operation,request,context,undefined,queue);
    return {accepted:true};
  } catch (err) {
    if (err instanceof ContractError) return {accepted:false,rule:p.checks.failure(err)};
    if (!fault(err)) throw err;
    return {accepted:false,error:err.name};
  }
}

async function run(p,path,operation) {
  const id=callerId(p,path);
  return scriptedRun(p,async runner=>{
    const expected=[],inputs=[];
    let rows=[];
    for (const step of path) {
      const arrived=await commitStep(runner,step);
      inputs.push({...arrived,atMs:step.input.atMs});
      rows=checkCommands(runner,expected,step,id);
    }
    const {frame,queued}=path.at(-1), context=runner.store.getContext(id);
    const bound=callerSnapshot(p,id,runner,path);
    if (!same(frame.context,context)) throw new RequestMismatch("SQLite stored a different request context");
    if (bound?.waiting?.operation===operation)
      return {inputs,context,requests:[bound.waiting.subject],writer:bound.writer};
    const issued=new Set(queued.flat().map(x=>x.attemptId));
    const requests=rows.filter(r=>r.kind===operation && issued.has(r.attemptId)).map(r=>r.payload);
    return {inputs,context,requests,...bound && {writer:bound.writer}};
  },{id});
}

// The old validator is useful even if the old program cannot run this
// script. Attribute a field change only after the same committed inputs.
async function original(old,example) {
  const {inputs,operation}=example, path=[];
  let frame;
  for (const input of structuredClone(inputs)) {
    if (frame?.waiting || (old.machine.local && input.event?.kind===old.machine.local.reply) || !valid(old,input)) return;
    const step=decision(old,frame,input);
    if (!step.frame) return;
    path.push({input,...step});
    frame=step.frame;
  }
  const prior=await run(old,path,operation);
  if (!same(prior.inputs,inputs) || !same(prior.context,example.context) ||
      prior.writer!==example.writer || prior.requests.length!==1) return;
  const [request]=prior.requests;
  if (!earlier(old,operation,request,prior.context).accepted)
    throw new RequestMismatch("Earlier validator rejected its own committed request");
  const change=delta(request,example.request);
  if (change) return {request,change};
}

export async function priorExamples(compiler,files,old,p,plan,groups,report,peer) {
  const until=performance.now()+limits.ms;
  const stats={decisions:0,stores:0};
  report.examples={limits,stats};
  const full=()=>stats.decisions>=limits.decisions || stats.stores>=limits.stores || performance.now()>=until;
  let current,previous;
  const gaps=new Set();
  function gap(e) {
    if (e instanceof RequestMismatch) throw e;
    if (gaps.size<8) gaps.add(e.message.slice(0,140));
  }
  try {
    current=await beforeHandoff(compiler,files[1],await enforcedProgram(compiler,files[1],p),peer);
    if (current.replayWriter) report.writer=current.info.local.writer.compiled;
  } catch (err) {report.examples.error=err.message.slice(0,150);return;}

  async function visit(row,denial,steps,path=[],frame) {
    const [head,...rest]=steps;
    if (full() || (frame?.state.tag??null)!==head.from || frame?.waiting ||
        p.machine.local && head.event===p.machine.local.reply) return;
    for (const input of eventSamples(plan,head,frame,inputsFor(p,head,frame,gaps))) {
      if (full()) return;
      if (!valid(p,input) || !Number.isSafeInteger(input.atMs) || input.atMs>limits.elapsedMs) continue;
      stats.decisions++;
      let next;
      try {next=decision(p,frame,input);}
      catch (err) {
        if (fault(err) || err instanceof ContractError) continue;
        throw err;
      }
      if (!next.frame) continue;
      const more=[...path,{input,...next}];
      if (rest.length) {
        const found=await visit(row,denial,rest,more,next.frame);
        if (found) return found;
        continue;
      }
      const {operation}=row;
      if (next.frame.waiting?.operation!==operation && !next.queued.flat().some(x=>x.kind===operation)) continue;
      stats.stores++;
      let recorded;
      try {recorded=await run(current,more,operation);}
      catch (err) {gap(err);continue;}
      const {requests,...sample}=recorded;
      for (const request of requests) {
        const prior=earlier(old,operation,request,sample.context);
        if (!prior.accepted && row.status==="proved")
          throw new RequestMismatch("SQLite issued a request excluded by the earlier checks on "+operation);
        if (prior.accepted===denial) continue;
        const example={operation,...sample,request,prior};
        if (denial && requests.length===1 && !full()) try {
          previous??=await beforeHandoff(compiler,files[0],old);
          stats.stores++;
          const baseline=await original(previous,example);
          if (baseline) example.baseline=baseline;
        } catch (err) {gap(err);}
        return example;
      }
    }
  }

  // Give possible failures first use of the bounded example search.
  for (const {row,targets} of groups.toSorted((a,b)=>Number(a.row.status==="proved")-Number(b.row.status==="proved"))) {
    if (!targets?.length || full()) continue;
    const candidates=targets.toSorted((a,b)=>Number(b.denial)-Number(a.denial));
    for (const target of candidates) try {
      if (full() || row.example || candidates[0].denial && !target.denial) break;
      const {h,header,goal,denial,strings}=target, search={explored:{assignments:0}};
      const scope={...plan,strings,startConditions:header};
      for (const {steps} of proposals(scope,[{h,goal}],search,gaps,limits)) {
        if (full()) break;
        const example=await visit(row,denial,steps);
        if (!example) continue;
        row.example=example;
        if (!example.prior.accepted) row.status="refused";
        break;
      }
    } catch (err) {gap(err);}
  }
  report.examples.gaps=[...gaps];
  if (full()) report.examples.truncated=true;
}
