// All ordinary answers to one issued command. A rule may admit replies
// in general while admitting none for this request and immutable context.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "./compare-rules.mjs";
import { actions,starts } from "./decision-model.mjs";
import { commitStep,decision } from "./guided-replay.mjs";
import { hash,requireThat,same } from "./load.mjs";
import { checkCommands,outbox,RequestMismatch } from "./replay-commands.mjs";
import { examples } from "./sample-values.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { model } from "./solver-values.mjs";
import { solve } from "./source-prefix.mjs";

const bounds={arguments:16,payloads:4,replay:2,elapsedMs:86400000,steps:6,decisions:192,commands:24,
  variants:8,proposals:4,bytes:2<<20,ms:3000};
const ordinary=tag=>!["TimedOut","Expired","UncertainCrash"].includes(tag);

// Every declared ordinary variant must have its own complete query.
// Even a single unguarded response prevents this finding.
function targets(p,checks) {
  const all=new Map();
  for (const [name,op] of Object.entries(p.layout.operations)) {
    if (!["read","write"].includes(op.mode)) continue;
    const tags=Object.keys(op.replies).filter(ordinary);
    if (!tags.length || tags.length>bounds.variants) continue;
    const rows=tags.map(tag=>checks.find(c=>c.operation===name && c.reply===tag));
    if (rows.every(c=>c?.query && !c.query.queue && !c.query.joins?.length)) all.set(name,rows);
  }
  return all;
}

// The compiler uses wire names and distinct integer atoms for strings.
// Fix the actual request. Never use a similarly named saved state field.
function proof({operation,reply,query},context,request) {
  const strings=[...query.strings];
  let script="; "+operation+"::"+reply+" with context and request fixed.\n"+
    "; "+query.variables.map(v=>v.id+"="+v.field).join(" ")+"\n"+
    "; Any typed answer (sat), then any answer passing all admission checks (unsat).\n"+query.smt;
  for (const {field,type,id} of query.variables) {
    if (field.startsWith("reply.")) continue;
    let v={context,request};
    for (const k of field.split(".")) {
      requireThat(Object.hasOwn(v,k),"Missing concrete field "+field);
      v=v[k];
    }
    requireThat(typeof v===type && ["number","boolean","string"].includes(type),"Different type at "+field);
    if (type==="string") {
      if (!strings.includes(v)) strings.push(v);
      v=strings.indexOf(v);
    }
    requireThat(typeof v==="boolean" || Number.isSafeInteger(v),"Unsafe admission value");
    script+="(assert (= "+id+" "+(v<0?"(- "+(-v)+")":String(v))+"))\n";
  }
  script+="; Text atoms "+JSON.stringify(strings)+"\n";
  script+="(assert oldTyped)\n(check-sat)\n(assert oldAccepts)\n(check-sat)\n";
  const expected=solve(script,bounds,1200).split("\n");
  if (same(expected,["sat","sat"])) return;
  requireThat(same(expected,["sat","unsat"]),"Inconclusive reply admission");
  return {script,proof:{digest:hash(script),expected}};
}

// A single refused exchange may suggest an amount or key outside
// the usual examples. Neither its reachability nor its refusal for
// other replies is assumed. Keep small-value limits out of the proof.
function suggestions(p,all,until) {
  const hints=structuredClone(p.hints);
  let tried=0;
  for (const {query:q} of [...all.values()].flat()) {
    const inputs=q.variables.filter(v=>!v.field.startsWith("reply.") && v.type!=="boolean");
    if (!inputs.length) continue;
    if (++tried>bounds.proposals || performance.now()>=until) break;
    const ids=q.variables.map(v=>v.id).join(" ");
    const small=q.variables.filter(v=>v.type==="number").map(v=>"(<= (- 1000000) "+v.id+" 1000000)");
    const test=q.smt+"(assert (and oldTyped (not oldAccepts) "+small.join(" ")+"))\n(check-sat)\n";
    try {
      if (solve(test,bounds,250)!=="sat") continue;
      const assignment=solve(test+"(get-value ("+ids+"))\n",bounds,250);
      requireThat(assignment.startsWith("sat\n"),"No suggested refusal");
      const values=model(q,assignment.slice(4));
      for (const v of inputs) {
        const list=v.type==="number"?hints.integers:hints.strings;
        list.unshift(values[v.field]);
      }
    } catch { /* An optional search hint failed. */ }
  }
  return {...p,hints};
}

// A bounded search can only propose a path. The certificate leaves
// every reply value free, including those our sampler never tried.
function* candidates(p,all,result,gaps,until) {
  const todo=[{path:[]}],seen=new Set(),guided=[suggestions(p,all,until)];
  for (const {path,frame} of todo) {
    const seeds=frame?actions(guided,[frame],bounds,gaps):starts(guided,bounds);
    for (const input of seeds) {
      if (result.decisions>=bounds.decisions || result.commands>=bounds.commands || performance.now()>=until) {
        gaps.add("search budget");return;
      }
      if (input.event?.kind.endsWith("::UncertainCrash") ||
          (input.event?.kind.endsWith("::TimedOut") && input.atMs===frame.now)) continue;
      result.decisions++;
      let next;
      try { next=decision(p,frame,input); }
      catch (e) {gaps.add(e.name);continue;}
      if (!next.frame) continue;
      const prefix=[...path,input],{context,pending}=next.frame;
      for (const cmd of next.queued.flat()) {
        if (!all.has(cmd.kind) || !pending.some(c=>c.attemptId===cmd.attemptId) ||
            (cmd.safeUntilMs!=null && cmd.safeUntilMs<=input.atMs)) continue;
        const key=JSON.stringify([context,cmd.kind,cmd.payload]);
        if (seen.has(key)) continue;
        if (result.commands>=bounds.commands) {gaps.add("search budget");return;}
        seen.add(key);result.commands++;
        yield {prefix,cmd,context};
      }
      if (prefix.length<bounds.steps && !p.machine.terminalTags.has(next.frame.state.tag))
        todo.push({path:prefix,frame:next.frame});
    }
  }
}

function attempt(p,{cmd,context},target) {
  const {operation,reply}=target;
  const shape=p.layout.operations[operation].replies[reply];
  const samples=examples(p,shape,bounds.payloads,[cmd.payload,context]);
  requireThat(samples.length,"Missing typed answer to "+reply);
  const {protocol}=p.machine;
  let example;
  for (const value of samples) {
    const answer=value===undefined?{tag:reply}:{tag:reply,value};
    protocol.reply(operation,answer);
    try {protocol.exchange(operation,cmd.payload,context,answer);return;}
    catch (e) {
      if (!(e instanceof ContractError)) throw e;
      const rule=p.checks.failure(e);
      requireThat(rule.operation===operation && rule.reply===reply,"Unexpected reply rule");
      example??={answer,rule};
    }
  }
  const q=proof(target,context,cmd.payload);
  if (q) return {...example,...q};
}

function image(run) {
  return ["envelopes","outbox","timers","machine_owners","deferred_inbox","consumed_events"].map(table=>
    run.store.db.prepare("SELECT * FROM "+table).all());
}

// A fresh runner hands the real claim to an adapter for each answer.
// Check the delivery synchronously at the SQLite boundary. The pump
// reports errors only after all sibling calls return and can expose
// just the first error. A quiet pump is no evidence of acceptance.
async function replay(fresh,{prefix,cmd,context},{answer,rule}) {
  return scriptedRun(fresh,async run=>{
    let frame;
    const issued=[];
    for (const input of prefix) {
      const next=decision(fresh,frame,input);
      requireThat(next.frame,"Input lost before dispatch");
      await commitStep(run,{input,steps:next.steps});
      checkCommands(run,issued,next);
      frame=next.frame;
    }
    const event={kind:cmd.kind+"::"+answer.tag,attemptId:cmd.attemptId,claimGen:1,
      ...(Object.hasOwn(answer,"value") && {payload:answer.value})};
    await run.claim([event]);
    const row=checkCommands(run,issued,{queued:[]}).find(c=>c.attemptId===cmd.attemptId);
    const call=run.calls.find(c=>c.attemptId===cmd.attemptId);
    requireThat(row?.status==="Dispatched" && call?.kind===cmd.kind && same(call.payload,cmd.payload) &&
      same(run.store.getContext("sample"),context) && same(run.state(),frame.state),"Different issued request");
    const count=run.trace.length;
    if (!rule) {
      const atMs=call.atMs+call.timeoutMs;
      await run.step({atMs,event});
      const retired=outbox(run).find(c=>c.attemptId===cmd.attemptId);
      requireThat(retired?.status==="Settled" && run.trace[count]?.event===event.kind,"Timeout did not commit");
      return {state:run.state().tag,atMs};
    }
    const before=image(run);
    fresh.machine.protocol.reply(call.kind,answer);
    try {
      const delivery=run.store.dispatchEvent(fresh.machine,"sample",event);
      requireThat(delivery.accepted && !delivery.duplicate && !delivery.deferred,"No delivery");
      throw new RequestMismatch("SQLite admitted a reply proved unable to pass its rules");
    } catch (e) {
      if (!(e instanceof ContractError) || !same(fresh.checks.failure(e),rule)) throw e;
      requireThat(count===run.trace.length && same(image(run),before),"Refusal changed committed data");
      return {call,state:run.state().tag,trace:run.trace};
    }
  });
}

export async function refusedReplies(compiler,file,p,checks,out) {
  if (p.machine.local) return;
  const all=targets(p,checks);
  if (!all.size) return;
  const result={status:"sampled",digest:p.info.digest,bounds,decisions:0,commands:0,examples:[],
    scope:"On each displayed SQLite call, no typed ordinary response can pass the executable reply checks. "+
      "Other calls, timeouts, expiry, crashes and progress are separate questions. Clocks and adapters are simulated.",
    limits:"Searches one example per operation. Assumes the exchange translation and Z3. "+
      "Requires ordinary variants with complete rules, typed samples and a replayed refusal for each."};
  const until=performance.now()+bounds.ms,gaps=new Set();
  let fresh;
  try {
    for (const sample of candidates(p,all,result,gaps,until)) {
      try {
        const operation=sample.cmd.kind,attempts=[];
        for (const target of all.get(operation)) {
          requireThat(performance.now()<until,"reply budget");
          const attemptResult=attempt(p,sample,target);
          if (!attemptResult) break;
          attempts.push(attemptResult);
        }
        if (attempts.length!==all.get(operation).length) continue;
        fresh??=await enforcedProgram(compiler,file,p);
        let example;
        for (const a of attempts) {
          const prefix=await replay(fresh,sample,a);
          requireThat(!example || same(example,prefix),"Different histories before reply");
          example=prefix;
        }
        const row={...example,context:sample.context,replies:[]};
        for (const [i,{script,...evidence}] of attempts.entries()) {
          if (out) {
            evidence.proof.file="refused-reply-"+result.examples.length+"-"+i+".smt2";
            writeFileSync(join(out,evidence.proof.file),script,{flag:"wx"});
          }
          row.replies.push(evidence);
        }
        result.examples.push(row);
        all.delete(operation);
        if (Object.hasOwn(p.layout.operations[operation].replies,"TimedOut"))
          row.timeout=await replay(fresh,sample,{answer:{tag:"TimedOut"}});
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        gaps.add(e.message.slice(0,120));
      }
      if (!all.size) break;
    }
  } catch (e) {
    if (e instanceof RequestMismatch) throw e;
    gaps.add(e.message.slice(0,120));
  }
  result.skipped=[...gaps];
  return result;
}
