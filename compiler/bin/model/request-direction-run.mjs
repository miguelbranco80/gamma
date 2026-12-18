// Try both directions around a fixed request. Bounds are certified by
// request-direction.mjs. A trial can establish attainability only.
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
import {query} from "./reply-result.mjs";
import {checkedDirections} from "./request-direction.mjs";
import {valid} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";

const max=Number.MAX_SAFE_INTEGER;
const cap={trials:64,bytes:6<<20,groups:8};
const get=(x,key)=>wire(key).split(".").reduce((v,k)=>v?.[k],x);
function replace(x,path,n) {
  const fields=path.split("."),k=fields.pop();
  const record=fields.reduce((t,k)=>t?.[k],x);
  if (!Number.isSafeInteger(record?.[k])) return false;
  record[k]=n;
  return true;
}

function probes(row,value) {
  const min=row.type==="Nat"?0:-max;
  const ns=[2,1,3,min,max];
  for (const s of Object.values(row.bounds)) {
    const n=Number(s);
    if (Number.isSafeInteger(n) && Math.abs(n)<max) ns.push(n+2,n+3,n+1);
  }
  const samples=[...new Set(ns)].filter(y=>y>=min && y<=max).map(y=>[2,y]);
  const lo=Number(row.bounds.lower);
  if (min===0 && lo < -2 && lo > -max) samples.push([-lo,0],[1-lo,0]);
  samples.push([min,max],[max,min],[value,value]);
  return samples.filter(([x,y],i)=>!samples.slice(0,i).some(([a,b])=>x===a && y===b));
}

function alternatives(direction,analyses,examples) {
  const choices=[];
  for (const x of examples) {
    if (x.fixed || x.prior.length || !Number.isSafeInteger(x.changed) ||
        x.operation!==direction.operation || x.next.event.kind!==direction.event ||
        !wire(direction.sent).endsWith("."+x.field)) continue;
    const r=analyses.find(r=>r.state===x.state && r.event===x.event && r.line===x.line && r.route===x.route &&
      r.field===x.field && r.to===direction.from);
    if (r) choices.push({x,r});
  }
  return choices;
}

function pin(plan,h,r,frame,input) {
  const {decision}=requestPins(h,{inputs:[input],prior:frame.state,context:frame.context},[...plan.strings]);
  const checks=h.routes.map(q=>query(and([h.domain,h.valid,decision,q.when])));
  const answers=solve(plan.smt+checks.join(""),cap).split("\n");
  return same(answers,h.routes.map(q=>q===r?"sat":"unsat"));
}

async function attempt(plan,p,direction,{x,r},launch,ask,offer) {
  const {init,read,next}=structuredClone(x);
  if (!replace(init,wire(launch.init),ask) || !replace(read.event.payload,x.field,offer)) return;
  const path=[],gaps=new Set();
  for (const input of [init,read,next]) {
    if (!valid(p,input)) return;
    const step=directReplyStep(p,path.at(-1)?.frame,input,gaps);
    if (!step || step.observation.emits.length) return;
    path.push(step);
  }
  const [before,held,last]=path;
  if (before.frame.state.tag!==r.state || held.frame.state.tag!==direction.from || held.queued.flat().length ||
    get({saved:held.frame.state.value},direction.saved)!==ask ||
    last.queued.flat().some(c=>c.readonly || c.kind!==direction.operation || c.safeUntilMs!=null && c.safeUntilMs<=next.atMs)) return;
  const h=plan.handlers.find(h=>h.from===r.state && h.event===r.event);
  if (!pin(plan,h,h.routes[r.route],before.frame,read)) return;
  const after=async run=>{
    if (!next.event.timerId) check(!(await run.pumpAt(next.atMs)).length,"Unexpected intervening decision");
    checkCommands(run,[],{queued:path.flatMap(s=>s.queued)});
    for (const c of run.claims) if (!c.readonly) check(run.store.ownsClaim(c),"Missing current write claim");
  };
  const {commits,calls,requests}=await eventTransaction(p,path,0,{validation:true,after});
  const reads=calls.filter(c=>c.readonly),writes=calls.filter(c=>!c.readonly);
  const source=reads.find(c=>c.attemptId===read.event.attemptId && c.claimGen===read.event.claimGen);
  const request=requests.find(q=>q.attemptId===source?.attemptId);
  const saved=get({saved:commits[1].state.value},direction.saved);
  check(source && source.kind===launch.operation && request?.status==="Settled" && request.readonly &&
    saved===ask && same(commits.map(c=>c.input),[init,read,next]),"Different read, clock or saved value");
  if (get(source.payload,x.field)!==ask) return;
  const issued=requests.filter(q=>!q.readonly);
  const [call]=writes;
  check(writes.length===issued.length && writes.length<=1 &&
    (!call || issued[0].status==="Dispatched" && issued[0].attemptId===call.attemptId && call.atMs===next.atMs &&
     call.kind===direction.operation && call.instanceId==="sample" && call.boot===1),"Different later handoff");
  const out={init,read,next,reads,saved,offer,initial:commits[1].views,views:commits[2].views};
  if (!call) return out;
  const sent=get({sent:call.payload},direction.sent);
  check(Number.isSafeInteger(sent),"Missing sent coordinate");
  const delta=BigInt(sent)-BigInt(saved),sign=delta<0?"below":delta>0?"above":"equal";
  check(direction.signs[sign]==="open" && delta>=BigInt(direction.bounds.lower) &&
    delta<=BigInt(direction.bounds.upper),"A real handoff violates the source bound");
  return {...out,call,sent,delta:String(delta)};
}

function compare(row,r,samples) {
  const [a]=samples;
  for (const b of samples.slice(1)) {
    const diff=change(a.read,b.read,true);
    check(same(a.init,b.init) && same(a.reads,b.reads) && same(a.next,b.next) &&
      diff?.path.join(".")==="event.payload."+r.field && diff.before===a.offer && diff.after===b.offer,
      "The request or another reply field changed");
    const c=r.claims,op=row.operation;
    if (a.call && b.call) {
      const effect=change(a.call,b.call,true);
      check(c[op+" both"]==="open" &&
        (same(a.call.payload,b.call.payload) || c[op+" body"]==="open") &&
        (a.call.timeoutMs===b.call.timeoutMs && a.call.safeUntilMs===b.call.safeUntilMs || c[op+" metadata"]==="open") &&
        (!effect || effect.path[0]!=="payload" || c[op+" only sent."+effect.path.slice(1).join(".")]==="open"),
        "Two issued commands contradict the paired field proof");
    }
    check((same(a.initial,b.initial) || c.viewNow==="open") && (same(a.views,b.views) || c.viewLater==="open") &&
      (!!a.call===!!b.call || c[op+" presence"]==="open") &&
      (!a.call || !b.call || a.sent===b.sent || c[op+" field "+wire(row.sent)]==="open"),
      "A handoff violates the continuation proof");
  }
}

export async function directionTrials(compiler,file,report,analysis,examples,out) {
  const plan=inductionPlan(compiler,file,report.digest,{views:true});
  const rows=checkedDirections(report,plan.digest,out),checks=checkedInfluence(analysis,plan.digest,out);
  requireThat(rows.length && checks.length,"Missing checked directional or continuation questions");
  const p=await enforcedProgram(compiler,file);
  requireThat(p.info.digest===plan.digest,"Different generated decision build");
  let attempts=0;
  const groups=[];
  for (const [row,d] of rows.entries()) if (d.bounds) for (const pair of alternatives(d,checks,examples)) {
    if (groups.length>=cap.groups || attempts>=cap.trials) break;
    const {x,r}=pair;
    const paths=report.launches.filter(l=>d.names.includes(l.name) && l.operation===r.event.split("::")[0] &&
      wire(l.field)==="sent."+r.field);
    const [launch,another]=new Map(paths.map(l=>[l.init,l])).values();
    if (!launch || another) continue;
    const original=get(x.read.event.payload,x.field),samples=[];
    for (const [n,v] of probes(d,original)) {
      if (attempts>=cap.trials) break;
      attempts++;
      const result=await attempt(plan,p,d,pair,launch,n,v);
      if (result) samples.push(result);
    }
    for (const list of Map.groupBy(samples,s=>s.saved).values()) compare(d,r,list);
    if (samples.length) groups.push({row,launch,state:r.state,reply:r.event,field:r.field,route:r.route,line:r.line,samples});
  }
  return {groups,attempts};
}
