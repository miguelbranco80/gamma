// A global difference may need a different start or receipt. This query is
// only a source of test inputs. Its extra assumptions never enter the proof.
import {and,or} from "./induction-logic.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {copy,input,link,saved,start} from "./order-formula.mjs";
import {matchedReceipt} from "./receipt-evidence.mjs";
import {question} from "./receipt-equation.mjs";
import {interventionPrefix,interventionProblem} from "./receipt-intervention-proof.mjs";
import {checkInterventionRuns,inserted,interventionRuns,result} from "./receipt-intervention-run.mjs";
import {interruptReceipt,receiptStep} from "./receipt-paths.mjs";
import {replayReceipts} from "./receipt-run.mjs";
import {viewLimits} from "./receipt-view-proof.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {query} from "./reply-result.mjs";
import {model} from "./solver-values.mjs";
import {substitute,valid} from "./source-inputs.mjs";
import {rename,solve} from "./source-prefix.mjs";

const eq=(x,y)=>"(= "+x+" "+y+")";
const integer=n=>n<0?"(- "+(-n)+")":String(n);
const kind=t=>t==="Bool"?"boolean":t==="String"?"string":"number";
const onlyOne=xs=>xs.length?"(= 1 (+ "+xs.map(x=>"(ite "+x+" 0 1)").join(" ")+"))":"false";
const loss=q=>q.loss.split("::")[1];
const slip=s=>s.direct.history.inputs[0].event.payload;

export function seekIntervention(p,plan,q,h,fields,s,runs) {
  const [init,more]=plan.handlers.filter(x=>x.from===null);
  requireThat(init && !more && s.start.inputs.length===1,"Search needs a write at startup");
  const first=copy(init,4),{a,b,c,d,common,issued,some}=interventionProblem(p,plan,q,h.event,fields);
  const original=s.start.inputs[0],at=s.recovered.history.inputs[0].atMs;
  const startup=or(first.routes.filter(r=>r.to===q.from).map(r=>and([
    r.when,link(a.vars,r.updates,saved),or(r.sends.filter(x=>x.kind==="write" && x.operation===s.write.kind)
      .map(x=>rename(x.when,first.index)))])));
  const different=s=>"(not "+s.all+")";
  const conditions=[common,issued,first.domain,startup,link(first.vars,a.vars,start),some(different),
    eq(first.vars.now,integer(original.atMs)),eq(a.vars.now,integer(s.write.atMs)),eq(b.vars.now,integer(at)),
    eq(c.vars.now,integer(at+runs.waitMs)),or([eq(d.vars.now,integer(at)),eq(d.vars.now,integer(at+runs.waitMs))])];

  const strings=[...plan.strings],variables=[];
  const unchanged=(side,role,old)=>{
    const same=[];
    for (const [key,id] of Object.entries(side.vars)) if ((role==="start"?start:input)(key)) {
      const t=side.h.shape[key],type=kind(t);
      requireThat(t && !key.includes("#") && variables.length<48,"Need small scalar startup, receipt and caller fields");
      variables.push({id,type,field:role+key.slice(5)});
      if (role==="caller") continue;
      let v=observed({start:old,input:old},key);
      requireThat(typeof v===type,"Missing original field "+key);
      if (type==="string") {
        if (!strings.includes(v)) strings.push(v);
        v=strings.indexOf(v);
      }
      same.push(eq(id,type==="boolean"?v:integer(v)));
    }
    return same;
  };
  const args=unchanged(first,"start",original.init),answers=unchanged(a,"receipt",slip(s));
  unchanged(d,"caller");
  requireThat(variables.length,"No scalar inputs to change");
  const tag=some(x=>x.directTag===s.direct.ending.tag?different(x):"false");
  const choices=[and([tag,...args,...answers]),and([tag,...args]),and([tag,onlyOne(args),...answers]),
    and([tag,onlyOne(args),onlyOne(answers)]),and([tag,onlyOne(args)]),tag,"true"];
  const prefix=interventionPrefix(plan,5)+"\n(assert "+and(conditions)+")\n";
  const replies=solve(prefix+choices.map(query).join(""),viewLimits).split("\n");
  requireThat(replies.length===choices.length && replies.every(x=>x==="sat" || x==="unsat"),"Incomplete sample search");
  const index=replies.indexOf("sat");
  if (index<0) return;
  const values=solve(prefix+"(assert "+choices[index]+")\n(check-sat)\n(get-value ("+
    variables.map(x=>x.id).join(" ")+"))\n",viewLimits);
  requireThat(values.startsWith("sat\n"),"Missing proposed inputs");
  const data=model({variables,strings},values.slice(4));
  return {init:substitute(original.init,data,["start"]),receipt:substitute(slip(s),data,["receipt"]),
    caller:substitute(inserted(runs.edits[0]).input.event.payload,data,["caller"])};
}
// Recompute the matching arguments. A formerly matching lookup can
// switch to another key after a startup change, even with identical tags.
function matching(expected,write,read,p) {
  const keys=Object.keys(read.payload);
  return keys.length>0 && keys.length===expected.length && keys.every(k=>{
    const hits=expected.filter(x=>x.read===k && !x.via);
    if (hits.length!==1 || !Object.hasOwn(write.payload,hits[0].write) ||
        !same(read.payload[k],write.payload[hits[0].write])) return false;
    if (!p) return true;
    const types=p.layout.operations[write.kind].payload[1];
    const keys=Object.keys(types).filter(arg=>same(types[arg],hits[0].type) && same(write.payload[arg],read.payload[k]));
    return same(keys,[hits[0].write]);
  });
}

export function checkedAlternative(s,q,x) {
  matchedReceipt(x,x,loss(q));
  requireThat(same(question(x),q) && same(s.type,x.type) && same(s.matching,x.matching) &&
    x.start.inputs.length===1 && x.start.inputs[0].atMs===s.start.inputs[0].atMs &&
    x.write.atMs===s.write.atMs && x.write.timeoutMs===s.write.timeoutMs &&
    x.recovered.history.read.atMs===s.recovered.history.read.atMs &&
    matching(s.matching,x.write,x.recovered.history.read),"Different proposed receipt paths or lookup arguments");
  return x;
}

const usable=x=>x?.steps.length===1 && !x.steps[0].ignored && !x.steps[0].deferred;
export async function replayIntervention(plan,p,fresh,h,q,s,{init,receipt,caller}) {
  if (s.start.inputs.length!==1) return;
  const original=s.start.inputs[0],gaps=new Set(),stats={timeouts:0,reopens:0,reads:0,replays:0};
  const start={...original,init},preferred={kind:h.event,...caller!==undefined && {payload:caller}};
  if (!valid(p,start) || !valid(p,{event:preferred})) return;
  const first=receiptStep(p,undefined,start,gaps);
  if (!usable(first) || first.frame.state.tag!==q.from) return;
  const r=interruptReceipt(p,[first],stats,gaps,loss(q));
  if (!r || !usable(r.lost) || r.lost.frame.state.tag!==q.checking || r.write.kind!==s.write.kind ||
      r.read.kind!==s.recovered.history.read.kind || r.write.timeoutMs!==s.write.timeoutMs ||
      !matching(s.matching,r.write,r.read,p)) return;

  const reply=(frame,prior)=>{
    const input={...prior,event:{...prior.event,payload:receipt}};
    if (!valid(p,input)) return;
    const step=receiptStep(p,frame,input,gaps);
    if (usable(step) && p.machine.terminalTags.has(step.frame.state.tag)) return step;
  };
  const direct=reply(r.frame,s.direct.history.inputs[0]);
  const recovered=reply(r.lost.frame,s.recovered.history.inputs[1]);
  if (!direct || !recovered) return;
  const test={...r,direct,recovered,matching:s.matching,type:s.type};
  let sample;
  try {
    sample=checkedAlternative(s,q,await replayReceipts(fresh,test,stats));
  } catch (error) {throw new RequestMismatch(error.message);}
  if (!same(sample.direct.ending.views,sample.recovered.ending.views))
    throw new RequestMismatch("New immediate histories disagree with the prior equality");
  const runs=await interventionRuns(plan,p,fresh,h,sample,preferred);
  checkInterventionRuns(sample,h.event,runs);
  if (!runs.edits.some(x=>same(inserted(x).input.event.payload,caller) && !same(result(x),result(runs.lookup)))) return;
  return {sample,runs,preferred};
}
