// Exploration, never a gate. Hypotheses are about admitted values in
// one fresh history. No owner predicates and no field-name similarities.
import {resolve} from "node:path";
import {batchPlan} from "../../../compiler/bin/model/batch-plan.mjs";
import {enforcedProgram} from "../../../compiler/bin/model/compare-rules.mjs";
import {starts} from "../../../compiler/bin/model/decision-model.mjs";
import {displayFields} from "../../../compiler/bin/model/display-fields.mjs";
import {decision,commitStep} from "../../../compiler/bin/model/guided-replay.mjs";
import {inductionPlan,sourceFacts} from "../../../compiler/bin/model/induction.mjs";
import {observed} from "../../../compiler/bin/model/invariant-samples.mjs";
import {requireThat,same,wireKey} from "../../../compiler/bin/model/load.mjs";
import {load} from "../../../compiler/bin/model/recovery.mjs";
import {ordinary} from "../../../compiler/bin/model/recurrence-store.mjs";
import {checkCommands} from "../../../compiler/bin/model/replay-commands.mjs";
import {edits,localPlans,rebuild} from "../../../compiler/bin/model/reply-local-plans.mjs";
import {replayLocalDeliveries} from "../../../compiler/bin/model/reply-local-store.mjs";
import {exchanged} from "../../../compiler/bin/model/reply-tickets.mjs";
import {examples} from "../../../compiler/bin/model/sample-values.mjs";
import {scriptedRun} from "../../../compiler/bin/model/scripted-run.mjs";
import {fault} from "../../../compiler/bin/model/source-inputs.mjs";
import {program} from "../../../compiler/bin/model/upgrade-store.mjs";
import {leaves,named} from "../../../compiler/bin/model/whole-record.mjs";

const compiler=resolve(import.meta.dirname,"../../../compiler/bin/gamma");
const order=["alternative","subject","matched","display","forward","choice"];
const pieces=k=>k?k.split("."):[];
const at=(o,k)=>pieces(k).reduce((x,f)=>x?.[f],o);
const tail=k=>pieces(k).slice(1).map(wireKey).join(".");
const label=(prefix,k)=>k?prefix+"."+k:prefix;
const eq=f=>same(f,{a:f.a,op:"==",b:f.b});
const alternative=x=>typeof x==="string"?x+"!":typeof x==="boolean"?!x:x+1;
function put(data,k,v) {
  if (!k) return v;
  const path=pieces(k), last=path.pop(), copy=structuredClone(data);
  at(copy,path.join("."))[last]=v;
  return copy;
}

function table(revised) {
  const entries=[],gaps=new Set(),payloads=new Set();
  function inspect(layout) {
    for(const [op,def] of Object.entries(layout.operations)) if(["read","write"].includes(def.mode))
      for(const [tag,type] of Object.entries(def.replies)) if(type && !["Expired","UncertainCrash"].includes(tag))
        payloads.add(op+"::"+tag);
  }
  const offer=(kind,event,key,origin,witness,reason)=>{
    const link=label("reply",key)+" == "+origin;
    const old=entries.find(t=>t.kind===kind && t.event===event && t.link===link);
    if (old?.witness) return;
    const row=old??{kind,event,link};
    if (!old) entries.push(row);
    if (witness) {row.witness=witness;delete row.reason;}
    else row.reason=reason;
  };
  const result=()=>{
    if(revised) for(const item of entries.filter(t=>t.kind==="subject" && t.witness)) {
      const [left,right]=item.link.split(" == ");
      if(entries.some(r=>{
        if(r.kind!=="subject" || !r.witness || r.event!==item.event) return false;
        const [a,b]=r.link.split(" == ");
        return left.startsWith(a+".") && right.startsWith(b+".") && left.slice(a.length)===right.slice(b.length);
      })) {item.reason="implied by the larger typed subject"; delete item.witness;}
    }
    const ranked=entries.filter(t=>t.witness).sort((a,b)=>order.indexOf(a.kind)-order.indexOf(b.kind));
    const top=ranked.slice(0,3).map(t=>t.event+" · require "+t.link+"?");
    return {top,ranked,declined:entries.filter(t=>!t.witness),gaps:[...gaps],
      noLink:[...payloads].filter(event=>!entries.some(e=>e.event===event))};
  };
  return {offer,gaps,result,inspect,revised};
}

// Check both sides against a recompiled program, with the ordinary
// validators and a real SQLite pump. No unclaimed reply is injected.
async function replay(p,fresh,path) {
  return scriptedRun(fresh,async run=>{
    const issued=[];
    let frame,last,from;
    for (const input of path) {
      from=frame?.state.tag;
      last=decision(p,frame,input);
      if (last.steps.length!==1 || last.steps[0].ignored || last.steps[0].deferred) return;
      const actual=await commitStep(run,{...last,input});
      checkCommands(run,issued,last);
      frame=last.frame;
      requireThat(same(run.state(),frame.state) && same(actual.event,input.event),"Different replay");
    }
    const e=path.at(-1).event, call=run.calls.find(c=>c.attemptId===e.attemptId);
    requireThat(call?.kind===e.kind.split("::")[0] && call.claimGen===e.claimGen,"Different handoff");
    const views=Object.fromEntries(Object.entries(fresh.views).map(([k,f])=>[k,f(run.state())]));
    return {call,from,answer:e.payload,state:run.state().tag,views,issued:last.queued.flat(),history:run.calls};
  });
}

// Explore only ordinary sequential reply prefixes. A failed or absent
// witness gives no information about the service or every execution.
function* prefixes(p,gaps) {
  const work=[...starts([p],{arguments:3})].map(input=>({path:[input]}));
  const seen=new Set();
  for(let i=0;i<work.length && i<160;i++) {
    const {path,parent}=work[i], end=path.at(-1);
    let next;
    try {next=decision(p,parent,end);}
    catch(e){if(!fault(e)) throw e; continue;}
    if(!next.frame || next.steps.length!==1 || next.steps[0].ignored || next.steps[0].deferred) continue;
    if(end.event?.payload!==undefined) yield {path,call:parent.pending[0]};
    const frame=next.frame, [call]=frame.pending;
    if(frame.pending.length!==1 || path.length>=7 || frame.timers.length || frame.waiting) continue;
    const key=JSON.stringify([frame.state.tag,call.kind]);
    if(seen.has(key)) continue;
    seen.add(key);
    for(const [tag,type] of Object.entries(p.layout.operations[call.kind].replies)) {
      if(["Expired","UncertainCrash"].includes(tag)) continue;
      const atMs=frame.now+(tag==="TimedOut"?call.timeoutMs:0);
      for(const payload of examples(p,type,2)) {
        const event={kind:call.kind+"::"+tag,attemptId:call.attemptId,claimGen:1,
          ...(payload!==undefined && {payload})};
        work.push({parent:frame,path:[...path,{atMs,event}]});
      }
    }
  }
  if(work.length>160) gaps.add("prefix budget");
}

function* fields(layout,type,gaps) {
  try {yield* leaves(layout,type);}
  catch {gaps.add("unsupported record or scalar shape");}
}
function forwards(rows,event,key) {
  return rows.filter(r=>r.event===event && r.scope==="handler").flatMap(r=>
    r.facts.filter(f=>eq(f) && typeof f.b==="string" && f.b.split(".")[0]==="input" && tail(f.b)===key)
      .map(f=>({operation:r.operation,key:f.a})));
}
// Equal sample strings in unrelated positions never identify a subject.
function sharesSubject(layout,earlier,current) {
  const a=layout.operations[earlier.kind].payload,b=layout.operations[current.kind].payload;
  const left=named(layout,a,"a"), right=named(layout,b,"b");
  const common=[...left.keys()].filter(k=>right.has(k));
  if(common.length) return common.length===1 && common.every(k=>left.get(k) && right.get(k) &&
    same(at(earlier.payload,tail(left.get(k))),at(current.payload,tail(right.get(k)))));
  let xs,ys;
  try {xs=[...leaves(layout,a)].filter(([,k])=>k!=="Bool");ys=[...leaves(layout,b)];}
  catch {return false;}
  return xs.length===1 && ys.length===1 && xs[0][1]===ys[0][1] &&
    same(at(earlier.payload,xs[0][0]),at(current.payload,ys[0][0]));
}
function flag(writes) {
  const flags=writes.flatMap(c=>Object.keys(c.payload).filter(k=>typeof c.payload[k]==="boolean")
    .map(k=>({kind:c.kind,key:k,value:c.payload[k]})));
  return flags.length===1?flags[0]:undefined;
}

const stable=(rows,op)=>rows.filter(r=>r.scope==="operation" && r.operation===op)
  .flatMap(r=>r.facts.filter(f=>eq(f) && f.b?.startsWith?.("start.")));
const sentFor=(rows,op,v)=>stable(rows,op).filter(f=>f.b===v).map(f=>tail(f.a));
function separate(rows,event,arg,links) {
  const source=stable(rows,event.split("::")[0]).filter(f=>tail(f.a)===arg);
  return source.length===1 && links.every(l=>sentFor(rows,l.operation,source[0].b)
    .some(path=>path!==tail(l.key)));
}

// Transfer an actual entry prerequisite to the same receipt on a second
// path. Check a matched and a changed reply, directly
// and after the original request times out in the same prefix.
async function alternativePath(p,fresh,facts,rows,t,path,base) {
  const current=path.at(-1).event, kind=base.call.kind;
  if(!base.call.readonly) return;
  const {operations}=p.layout;
  for(const rule of facts.prerequisites.filter(r=>r.kind==="entry" && r.event && r.terminal && !r.excluded)) {
    const [direct,tag]=rule.event.split("::");
    if(!tag) continue;
    if(operations[direct]?.mode!=="write" ||
        !same(operations[direct].replies[tag],operations[kind].replies[current.kind.split("::")[1]])) continue;
    const index=path.findIndex(x=>x.event?.kind===direct+"::TimedOut");
    if(index<1) continue;
    const prior=path[index].event;
    const sent=base.history.find(c=>c.attemptId===prior.attemptId);
    if(!sent) continue;
    for(const f of rule.facts.filter(eq)) {
      const input=[f.a,f.b].find(x=>x==="input" || x?.startsWith?.("input."));
      const start=[f.a,f.b].find(x=>x?.startsWith?.("start."));
      if(!input || !start || input.includes("#")) continue;
      const from=sentFor(rows,direct,start), to=sentFor(rows,kind,start);
      if(from.length!==1 || to.length>1) continue;
      const v=observed({start:path[0].init},start),key=tail(input);
      if(v===undefined || at(sent.payload,from[0])!==v ||
         to.length && at(base.call.payload,to[0])!==v) continue;
      const origin=to.length?"sent."+to[0]:start;
      t.offer("alternative",current.kind,key,origin,null,"no four matching controls");
      try {
        const controls=[];
        for(const val of [v,alternative(v)]) {
          const copy=structuredClone(path);
          const payload=put(current.payload,key,val);
          copy.at(-1).event.payload=payload;
          const a=await replay(p,fresh,[...path.slice(0,index),
            {atMs:sent.atMs,event:{...prior,kind:rule.event,payload}}]);
          const b=await replay(p,fresh,copy);
          if(!a || !b || a.from!==rule.from || !same(a.call,sent) || !same(b.history,base.history) ||
              !same(a.answer,b.answer) || b.state!==rule.target ||
              (val===v)!==(a.state===rule.target)) break;
          controls.push({direct:a.state,recovered:b.state});
        }
        if(controls.length===2) t.offer("alternative",current.kind,key,origin,
          {aligned:v,different:alternative(v),result:{rule:rule.event,required:start,controls}});
      } catch(e) {if(!fault(e)) throw e;}
    }
  }
}

async function ordinaryQuestions(file,p,facts,t) {
  const {offer,gaps}=t, {layout}=p;
  const fresh=await program(compiler,file,p);
  const rows=facts.outgoing?.status==="analyzed"?facts.outgoing.rows:[];
  const plan=inductionPlan(compiler,file,p.info.digest);
  const displays=await displayFields(compiler,file,p.info.digest,plan);
  const probes=[...prefixes(p,gaps)];
  for(const row of displays?.rows??[]) if(row.status==="proved" && row.source.startsWith("start.")) {
    const path=row.samples[0].trace, [kind]=row.event.split("::");
    probes.push({path,call:{kind,payload:null},display:row});
  }
  for(const {path,call,display} of probes) {
    const {kind:event,payload}=path.at(-1).event;
    const op=layout.operations[call.kind], type=op.replies[event.split("::")[1]];
    const a=[...fields(layout,op.payload,gaps)], b=[...fields(layout,type,gaps)];
    const base=await replay(p,fresh,path);
    if(!base) continue;
    const sent=base.call.payload;
    async function contrast(kind,key,origin,aligned,different,observe,seed=payload) {
      offer(kind,event,key,origin,null,"no matching pair");
      async function run(v) {
        const copy=structuredClone(path);
        copy.at(-1).event.payload=put(seed,key,v);
        return replay(p,fresh,copy);
      }
      try {
        const x=await run(aligned), y=await run(different);
        if(!x || !y || !same(x.history,y.history) || same(x.answer,y.answer)) return;
        const result=observe(x,y);
        if(result) offer(kind,event,key,origin,{aligned,different,result});
      } catch(e) {if(!fault(e)) throw e;}
    }
    if(display) {
      const {source,probe,field}=display;
      const anchors=rows.filter(r=>r.operation===call.kind && r.scope==="operation")
        .flatMap(r=>r.facts.filter(f=>eq(f) && f.b===source).map(f=>tail(f.a)));
      const k=tail(probe);
      if(anchors.length!==1 || b.filter(([,type])=>type===display.type).length!==1) {
        gaps.add(event+" · nonunique request or reply for "+field); continue;
      }
      const v=at(sent,anchors[0]);
      if(v===undefined || observed({start:path[0].init},source)!==v) continue;
      const other=display.samples.find(s=>s.changed!==v)?.changed;
      if(other===undefined) continue;
      await contrast("display",k,label("sent",anchors[0]),v,other,(x,y)=>
        [x,y].every(r=>r.state===display.to && observed(r.views,field)===v) && {field,shown:v,source});
      continue;
    }
    if(t.revised) await alternativePath(p,fresh,facts,rows,t,path,base);
    const requested=named(layout,op.payload,"sent"), replies=named(layout,type,"reply");
    for(const [shape,k] of replies) if(requested.has(shape)) {
      const arg=requested.get(shape);
      if(!k || !arg) {gaps.add(event+" · repeated "+shape);continue;}
      const record=at(sent,tail(arg)), f=[...fields(layout,shape,gaps)][0];
      if(!f || !record) continue;
      const other=put(record,f[0],alternative(at(record,f[0])));
      await contrast("subject",tail(k),arg,record,other,(x,y)=>
        x.state===y.state && same(x.views,y.views) && {state:x.state,views:x.views});
      if(!t.revised) continue;
      // Check a bit only on an aligned copy of the very same record.
      // A second usable Boolean or a repeated subject gives no question.
      const bools=b.filter(([path,v])=>v==="Bool" && !path.startsWith(tail(k)+"."));
      const prior=base.history.filter(w=>!w.readonly && (w.attemptId===base.call.attemptId ||
        path.some(s=>s.event?.kind===w.kind+"::TimedOut" && s.event.attemptId===w.attemptId)) &&
        Object.values(w.payload).some(v=>same(v,record)));
      const bit=flag(prior);
      if(!bit || bools.length!==1) continue;
      const bitKey=bools[0][0];
      const what=bit.kind===base.call.kind?"sent."+bit.key:bit.kind+"."+bit.key;
      await contrast("matched",bitKey,what,bit.value,!bit.value,(x,y)=>
        x.state===y.state && same(x.views,y.views) && {state:x.state,views:x.views,anchor:k},
        put(payload,tail(k),record));
    }
    for(const [key,kind] of b) {
      const options=a.filter(([,type])=>type===kind);
      const target=forwards(rows,event,key);
      if(target.length && options.length!==1) gaps.add(event+" · no unique "+kind+" request for "+label("reply",key));
      if(target.length && options.length===1) {
        const [arg]=options[0],v=at(sent,arg);
        if(v===undefined) continue;
        if(t.revised && separate(rows,event,arg,target)) {
          offer("forward",event,key,label("sent",arg),null,"both separately retained");
          continue;
        }
        await contrast("forward",key,label("sent",arg),v,alternative(v),(x,y)=>{
          for(const f of target) {
            const get=z=>z.issued.filter(c=>c.kind===f.operation);
            if([x,y].every(z=>get(z).length===1 && observed({sent:get(z)[0].payload},f.key)===at(z.answer,key)))
              return {operation:f.operation,field:f.key};
          }
        });
      }
      if(kind!=="Bool") continue;
      const writes=base.history.filter(w=>!w.readonly && w.attemptId<base.call.attemptId &&
        sharesSubject(layout,w,base.call));
      const bit=flag(writes);
      if(!bit) {gaps.add(event+" · no single earlier Boolean");continue;}
      await contrast("choice",key,bit.kind+"."+bit.key,bit.value,!bit.value,(x,y)=>
        !same(x.views,y.views) && {before:x.views,after:y.views});
    }
  }
}

async function pairedQuestions(file,p,facts,t) {
  const {offer,gaps}=t;
  const pair=await load(compiler,file);
  if(!pair.writer || pair.local?.task.compiled!==p.info.digest) {gaps.add("no linked local peer"); return;}
  const source=await ordinary(compiler,pair), fresh=await ordinary(compiler,pair);
  requireThat(source.info.digest===fresh.info.digest && source.writer.info.digest===fresh.writer.info.digest,
    "different paired build");
  const {base,plans}=localPlans(source,await batchPlan(source),{trials:0},gaps);
  const [a,other]=await replayLocalDeliveries(fresh,base);
  t.inspect(source.writer.layout);
  const event=a.history.at(-1).event;
  for(const {kind,slot,plan,swap} of plans) if(slot===0 && (kind==="reply" || kind==="other-ticket")) {
    const [b]=await replayLocalDeliveries(fresh,plan);
    if(kind==="other-ticket" && exchanged(a,b,other,swap))
      offer("subject",event,swap.answer.join("."),"sent."+swap.request.join("."),
        {aligned:a.subject,different:other.subject,result:a.views});
    if(kind==="reply") {
      const diff=edits(a.input.event.payload,b.input.event.payload);
      if(diff.length!==1 || typeof diff[0].before!=="boolean" || same(a.views,b.views) ||
          !same(a.writer.claim,b.writer.claim) || !same(a.history.slice(0,-2),b.history.slice(0,-2))) continue;
      const writes=a.history.slice(0,-2).filter(t=>t.instanceId===a.batch)
        .flatMap(t=>t.issued??[]).filter(c=>!c.readonly && Object.values(c.payload).some(x=>same(x,a.subject)));
      const bit=flag(writes);
      if(!bit) {gaps.add(event+" · no single earlier Boolean");continue;}
      const [x,y]=bit.value===diff[0].before?[a,b]:[b,a];
      offer("choice",event,diff[0].path.join("."),bit.kind+"."+bit.key,
        {aligned:bit.value,different:!bit.value,result:[x.views,y.views]});
    }
  }
  for(const [i,row] of base.callers[0].path.entries()) {
    if(!row.reply || row.reply.value==null) continue;
    const input=row.input.event,kind=input.kind.split("::")[0], op=p.layout.operations[kind];
    const call=e=>e.history.filter(t=>t.instanceId===e.instance).flatMap(t=>t.issued??[]).find(c=>c.attemptId===input.attemptId);
    const args=call(a);
    if(args?.kind!==kind) continue;
    for(const [key,type] of fields(p.layout,op.replies[row.reply.tag],gaps)) {
      const links=forwards(facts.outgoing?.rows??[],input.kind,key).filter(f=>f.operation===a.operation);
      if(!links.length) continue;
      const options=[...fields(p.layout,op.payload,gaps)].filter(([,t])=>t===type);
      if(options.length!==1) {gaps.add(input.kind+" · no unique "+type+" request");continue;}
      const [arg]=options[0],v=at(args.payload,arg);
      if(t.revised && separate(facts.outgoing.rows,input.kind,arg,links)) {
        offer("forward",input.kind,key,label("sent",arg),null,"both separately retained");
        continue;
      }
      offer("forward",input.kind,key,label("sent",arg),null,"no matching pair");
      async function trial(x) {
        const copy=structuredClone(base),reply=copy.callers[0].path[i].reply;
        reply.value=put(reply.value,key,x);
        if(rebuild(source,copy)) return (await replayLocalDeliveries(fresh,copy))[0];
      }
      const x=await trial(v),y=await trial(alternative(v));
      if(!x || !y || !same(call(x),call(y)) || !same(call(x),args) ||
         !same(x.inputs.slice(0,i),y.inputs.slice(0,i))) continue;
      const f=links.find(f=>[x,y].every(e=>
        observed({local:true,sent:e.subject},f.key)===at(e.inputs[i].event.payload,key)));
      if(f) offer("forward",input.kind,key,label("sent",arg),
        {aligned:v,different:alternative(v),result:{operation:a.operation,field:f.key}});
    }
  }
}

export async function questions(file,round) {
  requireThat(round===1 || round===2,"Expected round 1 or 2");
  const p=await enforcedProgram(compiler,file), t=table(round===2);
  requireThat(!p.info.enforcements,"Expected source without executable rules");
  t.inspect(p.layout);
  const facts=sourceFacts(compiler,file);
  requireThat(facts.digest===p.info.digest && facts.status==="proved","Incomplete source facts");
  if(p.machine.local?.role==="writer") t.gaps.add("inspect through the caller");
  else if(p.machine.local) await pairedQuestions(file,p,facts,t);
  else await ordinaryQuestions(file,p,facts,t);
  return t.result();
}
