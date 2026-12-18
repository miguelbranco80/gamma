// Witness search only. Issue a read at launch, change just one echoed
// scalar, then try one common caller input or real timer. An earlier
// sibling and a shared later service answer are optional. Only the
// generated machine, SQLite queue and observed handoff can confirm it.
import {enforcedProgram} from "./compare-rules.mjs";
import {checkEarly as check} from "./early-input-run.mjs";
import {requestPins} from "./event-requests.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {and} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {requireThat,same} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {change} from "./receipt-run.mjs";
import {checkCommands} from "./replay-commands.mjs";
import {checkedInfluence} from "./reply-influence.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {query as test,wrong,once} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {query,rename,solve} from "./source-prefix.mjs";

const bounds={bytes:4<<20,elapsedMs:86400000,goals:80,models:20};
const eq=(a,b)=>"(= "+a+" "+b+")";
const coordinate=(shape,field)=>Object.keys(shape).find(k=>wire(k).split(".").slice(1).join(".")===field);

function proposal(plan,row,start,mode,reply,a,b,key,bodyKey) {
  const n=start.length;
  const other=term=>term.replace(/\b([xt])(\d+)_(\d+)\b/g,(x,id,i,k)=>Number(i)<n?x:id+(2+Number(i))+"_"+k);
  const left=query([...start,reply,a],plan,bounds),right=query([...start,reply,b],plan,bounds);
  const {variables,strings}=left;
  const selected=rename(reply.h.vars[key],n);
  const variable=variables.find(v=>v.id===selected);
  requireThat(variable,"Missing changed input");
  const terms=[left.test,left.immediate,left.small,other(right.test),other(right.small),other(right.immediate),
    wrong(selected,other(selected))];
  // Start with an echo on every common scalar path. This is a search
  // preference only. The proof imposes no such service requirement.
  const linked=new Set(),common=[],different=[];
  for (const [i,{h}] of [...start,reply].entries()) if (i) {
    const issued=start[0].r.sends.find(s=>s.operation===h.event.split("::")[0]);
    terms.push(rename(issued.when,0));
    for (const [field,type] of Object.entries(h.shape)) if (field.startsWith("input.")) {
      const arg=coordinate(issued.shape,wire(field).slice(6));
      if (arg && issued.shape[arg]===type && issued.fields[arg]) {
        const value=rename(h.vars[field],i),request=rename(issued.fields[arg],0);
        if (i===n) common.push(wire(field).slice(6));
        if (mode==="mismatch" && value!==selected) different.push(wrong(value,request));
        else terms.push(eq(value,request));
        linked.add(value);
      }
    }
  }
  // As a separate last resort, hold one other mismatched read field
  // fixed across the pair. The selected coordinate still echoes on A.
  if (mode==="mismatch") terms.push(different.length?once(different):"false");
  for (const {id} of variables) if (id!==selected && id!==other(id)) terms.push(eq(id,other(id)));
  const [first]=a.r.sends,[second]=b.r.sends;
  const A=x=>rename(x,n+1),B=x=>other(A(x));
  const live=s=>and([s.when,...s.safeUntil?["(> "+s.safeUntil+" "+a.h.vars.now+")"]:[]]);
  if (first) terms.push(A(live(first)));
  if (second) terms.push(B(live(second)));
  if (first && second) {
    terms.push(eq(A(first.timeout),B(second.timeout)));
    if (first.safeUntil) terms.push(eq(A(first.safeUntil),B(second.safeUntil)));
    for (const k of Object.keys(first.fields)) {
      const left=A(first.fields[k]),right=B(second.fields[k]);
      if (k===bodyKey) terms.push(eq(left,selected),eq(right,other(selected)));
      else terms.push(eq(left,right));
    }
  }
  // Prefer fresh identifiers over reusing unrelated status strings,
  // and small positive quantities over zero when either is possible.
  const preferred=[],fresh=[];
  for (const {field,id,type} of variables) if (!field.endsWith(":now") && !field.startsWith((n+1)+":")) {
    if (type==="string" && !linked.has(id)) fresh.push(id);
    if (type==="number") preferred.push("(> "+id+" 0)");
  }
  if (variable.type==="string" && first) fresh.push(other(selected));
  if (variable.type==="number") preferred.push(eq(other(selected),"(+ "+selected+" 1)"));
  if (fresh.length>1) preferred.push("(distinct "+fresh.join(" ")+")");
  for (const v of fresh) preferred.push("(>= "+v+" "+strings.length+")");
  return {row,mode,common,test:and(terms),prefer:and(preferred),strings,
    variables:[...variables,{...variable,id:other(selected),field:"changed"}],
    start,reply,a,b,key,bodyKey,operation:(first??second).operation};
}

function* prefixes(plan,init,r,send,extra) {
  const start={h:init,r};
  if (!extra) {yield [start];return;}
  for (const h of plan.handlers) if (h.from===r.to && h.event.includes("::") &&
      Object.keys(h.shape).some(k=>k.startsWith("input."))) {
    const [sibling,another]=r.sends.filter(s=>s.operation===h.event.split("::")[0]);
    if (!sibling || another || sibling===send) continue;
    for (const q of h.routes) if (!q.entered && q.to===r.to && !q.sends.length) yield [start,{h,r:q}];
  }
}

function* goals(plan,rows,mode) {
  const init=plan.handlers.find(h=>h.from===null);
  for (const row of rows) {
    if (!row.field || row.claims.store!=="open") continue;
    const h=plan.handlers.find(h=>h.from===row.state && h.event===row.event);
    const r=h.routes[row.route],key=coordinate(Object.fromEntries(Object.entries(h.shape).filter(([k])=>k.startsWith("input."))),row.field);
    if (!key || r.sends.length) continue;
    for (const first of init.routes) {
      if (first.to!==h.from || !first.sends.every(s=>s.kind==="read")) continue;
      const [send,more]=first.sends.filter(s=>s.operation===h.event.split("::")[0]);
      if (!send || more) continue;
      const args=coordinate(send.shape,row.field);
      if (!args || send.shape[args]!==h.shape[key] || !send.fields[args]) continue;
      const reply={h,r};
      for (const start of prefixes(plan,init,first,send,mode==="sibling")) for (const next of plan.handlers) {
        if (next.from!==r.to || next.event.includes("::")) continue;
        for (const to of next.routes) {
          const [write]=to.sends;
          if (to.sends.length!==1 || write.kind!=="write") continue;
          const a={h:next,r:to},op=write.operation;
          for (const bodyKey of Object.keys(write.fields)) {
            if (write.shape[bodyKey]===h.shape[key] && row.claims[op+" only "+wire(bodyKey)]==="open")
              yield proposal(plan,row,start,mode,reply,a,a,key,bodyKey);
          }
          if (row.claims[op+" presence"]==="open") for (const skip of next.routes) if (!skip.sends.length) {
            const b={h:next,r:skip};
            yield proposal(plan,row,start,mode,reply,a,b,key);
            yield proposal(plan,row,start,mode,reply,b,a,key);
          }
        }
      }
    }
  }
}

function build(p,goal,values,changed) {
  const path=[],gaps=new Set();
  for (const [i,{h,r}] of [...goal.start,goal.reply,changed?goal.b:goal.a].entries()) {
    const fields=Object.fromEntries(Object.entries(values).filter(([k])=>k.startsWith(i+":")).map(([k,v])=>[k.slice(2),v]));
    if (changed && i===goal.start.length) fields[goal.key]=values.changed;
    const prior=path.at(-1)?.frame;
    const input=inputsFor(p,{event:h.event,fields},prior,gaps).find(x=>valid(p,x));
    if (!input) return;
    const step=directReplyStep(p,prior,input,gaps);
    if (!step || step.frame.state.tag!==r.to || step.entries[0]!==r.entered || step.observation.emits.length) return;
    path.push(step);
  }
  return path;
}

function pin(plan,goal,left,right) {
  const checks=[];
  for (const [path,last] of [[left,goal.a],[right,goal.b]]) {
    for (const [i,{h,r}] of [...goal.start.slice(1),goal.reply,last].entries()) {
      const frame=path[i].frame;
      const {decision}=requestPins(h,{inputs:[path[i+1].input],prior:frame.state,context:frame.context},[...plan.strings]);
      for (const exit of h.routes) checks.push({test:test(and([h.domain,h.valid,decision,exit.when])),answer:r===exit?"sat":"unsat"});
    }
  }
  return same(solve(plan.smt+checks.map(c=>c.test).join(""),bounds).split("\n"),checks.map(c=>c.answer));
}

async function replay(p,path) {
  const last=path.at(-1).input;
  const after=async run=>{
    if (!last.event.timerId)
      check(!(await run.pumpAt(last.atMs)).length,"A second decision preceded the handoff");
    checkCommands(run,[],{queued:path.flatMap(s=>s.queued)});
    for (const claim of run.claims) if (!claim.readonly)
      check(run.store.ownsClaim(claim),"Wrong live write generation");
  };
  const {calls,requests,commits}=await eventTransaction(p,path,0,{validation:true,after});
  const first=commits.slice(0,-2),[read,next]=commits.slice(-2);
  const source=requests.find(q=>q.attemptId===read.input.event.attemptId);
  const writes=calls.filter(c=>!c.readonly),[write]=writes;
  const issued=requests.filter(c=>!c.readonly);
  check(source?.status==="Settled" && source.readonly && source.kind===read.input.event.kind.split("::")[0] &&
    calls.some(c=>c.attemptId===source.attemptId && c.boot===1 && c.atMs===first[0].input.atMs) &&
    source.claimGen===read.input.event.claimGen && writes.length===issued.length && writes.length<=1 &&
    (!write || issued[0].status==="Dispatched" && write.atMs===next.input.atMs &&
      write.attemptId===issued[0].attemptId && write.boot===1 && write.instanceId==="sample"),"Missing real handoff");
  return {first,source,reads:calls.filter(c=>c.readonly),input:read.input,initial:read.views,
    stored:read.state,next:next.input,views:next.views,write};
}

function compare(goal,a,b) {
  const {row,bodyKey,operation}=goal;
  const diff=change(a.input,b.input,true);
  check(diff?.path.join(".")==="event.payload."+row.field && same(a.first,b.first) && same(a.source,b.source) &&
    same(a.reads,b.reads) && same(a.next,b.next) && a.stored.tag===b.stored.tag && !same(a.stored,b.stored) &&
    a.input.event.kind===row.event && (a.write??b.write)?.kind===operation &&
    diff.before===row.field.split(".").reduce((v,k)=>v[k],a.source.payload),"Not a one-field echo contrast");
  const get=(x,k)=>k.split(".").reduce((v,p)=>v[p],x);
  const fixed=goal.common.filter(k=>get(a.input.event.payload,k)!==get(a.source.payload,k));
  check(fixed.length===Number(goal.mode==="mismatch"),"Different fixed mismatch");
  const output=bodyKey?wire(bodyKey).split(".").slice(1).join("."):undefined;
  const actual=change(a.write,b.write,true);
  check(bodyKey?actual?.path.join(".")==="payload."+output && actual.before===diff.before &&
    actual.after===diff.after:!!a.write!==!!b.write && !!a.write===!!goal.a.r.sends.length,"Unexpected write difference");
  return {state:row.state,event:row.event,field:row.field,route:row.route,line:row.line,
    init:a.first[0].input,prior:a.first.slice(1).map(c=>c.input),reads:a.reads,read:a.input,changed:diff.after,next:a.next,
    initial:[a.initial,b.initial],views:[a.views,b.views],writes:[a.write??null,b.write??null],operation,
    ...(output && {output}),...(fixed.length && {fixed:fixed[0]})};
}

// A common typed answer can agree with only one of the two changed
// request bodies. Record it as a hypothetical service answer, separate
// from the difference already observed before any write was answered.
async function sharedAnswer(p,example,paths) {
  const {writes:[write],operation:op,next,output}=example;
  if (!output) return;
  const gaps=new Set();
  for (const [tag,type] of Object.entries(p.layout.operations[op].replies)) if (type) {
    const event=op+"::"+tag;
    const inputs=inputsFor(p,{event,fields:{now:next.atMs}},paths[0].at(-1).frame,gaps);
    for (const input of inputs) {
      if (input.event.attemptId!==write.attemptId || input.atMs!==next.atMs || !valid(p,input)) continue;
      const steps=paths.map(path=>directReplyStep(p,path.at(-1).frame,input,gaps));
      if (!steps.every(s=>s?.observation.done) || same(steps[0].observation.views,steps[1].observation.views)) continue;
      const views=[];
      for (const [i,path] of paths.entries()) {
        const {calls,commits}=await eventTransaction(p,[...path,steps[i]],0,{validation:true});
        check(same(calls,[...example.reads,example.writes[i]]) && same(commits.at(-1).input,input) &&
          same(commits.at(-2).views,example.views[i]),"Different history for shared answer");
        views.push(commits.at(-1).views);
      }
      check(!same(views[0],views[1]),"Missing public difference after the common answer");
      return {input,views};
    }
  }
}

export async function influenceExamples(compiler,file,report,out) {
  const plan=inductionPlan(compiler,file,report.digest,{views:true});
  const rows=checkedInfluence(report,plan.digest,out);
  requireThat(rows.length,"Missing checked continuation proof");
  const p=await enforcedProgram(compiler,file);
  check(p.info.digest===plan.digest,"Different generated witness program");
  const results=[],stats={goals:0,models:0,replays:0},found=new Set();
  for (const mode of ["direct","sibling","mismatch"]) {
    const jobs=[];
    for (const g of goals(plan,rows.filter(r=>!found.has(r)),mode)) {
      if (stats.goals>=bounds.goals) break;
      jobs.push(g);stats.goals++;
    }
    if (!jobs.length) continue;
    const head=Array.from({length:mode==="sibling"?6:5},(_,i)=>rename(plan.smt,i)).join("");
    const solved=solve(head+jobs.map(g=>test(g.test)+test(and([g.test,g.prefer]))).join(""),bounds).split("\n");
    requireThat(solved.length===2*jobs.length,"Incomplete contrast search");
    for (const [i,g] of jobs.entries()) {
      if (solved[2*i]!=="sat" || stats.models>=bounds.models || found.has(g.row)) continue;
      stats.models++;
      const chosen=solved[2*i+1]==="sat"?and([g.test,g.prefer]):g.test;
      const answer=solve(head+"(assert "+chosen+")\n(check-sat)\n(get-value ("+g.variables.map(x=>x.id).join(" ")+"))\n",bounds);
      requireThat(answer.startsWith("sat\n"),"Missing contrast model");
      const v=model(g,answer.slice(4));
      const left=build(p,g,v,false),right=build(p,g,v,true);
      if (!left || !right || !pin(plan,g,left,right)) continue;
      const pair=compare(g,await replay(p,left),await replay(p,right));
      const shared=await sharedAnswer(p,pair,[left,right]);
      if (shared) {
        check(g.row.claims.viewLater==="open","A replay changed a proved public read");
        pair.shared=shared;
        stats.replays+=2;
      }
      results.push(pair);
      found.add(g.row);
      stats.replays+=2;
    }
  }
  return {stats,results};
}
