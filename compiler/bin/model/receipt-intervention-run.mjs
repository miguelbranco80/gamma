// Hold the original read at its adapter, commit exactly one caller input,
// then deliver the original reply. Compare to two fresh unedited runs.
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {checkEarly as check,replayEarly} from "./early-input-run.mjs";
import {eventSamples} from "./event-words.mjs";
import {observed} from "./invariant-samples.mjs";
import {requireThat,same} from "./load.mjs";
import {comparable,maxTerms} from "./receipt-intervention-proof.mjs";
import {wire} from "./receipt-origin-model.mjs";
import {change,observingInputs} from "./receipt-run.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {distinct} from "./sample-values.mjs";
import {inputsFor,substitute,valid} from "./source-inputs.mjs";

const maxTrials=8;
export const inserted=run=>run.commits.at(-2);
export const result=run=>run.commits.at(-1).views;
const args=s=>s.start.inputs[0].init;

function checkRun(s,run,mode,event,waitMs) {
  const {commits,requests,calls,reboots=[]}=run;
  const expected=mode==="direct"?s.direct:s.recovered;
  const {history,ending}=expected;
  const inputs=[...s.start.inputs,...history.inputs];
  if (mode!=="direct") {
    check((waitMs===0 || waitMs===1) && waitMs<history.read.timeoutMs,"Invalid time before the read reply");
    inputs[inputs.length-1]={...inputs.at(-1),atMs:history.read.atMs+waitMs};
  }
  check(commits.every(c=>c.decisions.length===1 && same(c.state,c.decisions[0].state) &&
    c.decisions[0].atMs===c.input.atMs && c.decisions[0].event===(c.input.event?.kind??"init") &&
    !c.decisions[0].ignored && !c.decisions[0].deferred),
    "Different decisions, clock or saved states");
  if (mode==="edit") {
    const extra=inserted(run),[d]=extra.decisions;
    check(d.phase==="Step" && !d.queued.length &&
      d.event===event && extra.input.event.kind===event && extra.input.event.eventId==="during-read" &&
      !extra.input.event.attemptId && !extra.input.event.timerId &&
      d.atMs>=history.read.atMs && d.atMs<=inputs.at(-1).atMs &&
      extra.input.atMs===d.atMs && extra.state.tag===history.steps[0].state &&
      extra.attempts.some(x=>x.attemptId===history.read.attemptId && x.status==="Dispatched"),
      "No single caller decision with the original read in flight");
    inputs.splice(-1,0,extra.input);
  } else check(same(ending.views,result(run)) && commits.at(-1).state.tag===ending.tag,"Changed immediate result");
  check(same(inputs,commits.map(x=>x.input)) && same(calls,history.read?[s.write,history.read]:[s.write]) &&
    same(reboots,history.reboots) && same(commits[s.start.inputs.length-1].state,s.start.state) &&
    requests.length===calls.length && requests.every(({status,...r},i)=>{
      const {instanceId,atMs,boot,...cmd}=calls[i];
      return status==="Settled" && same(cmd,r);
    }),"Changed receipt, timing, owner or queued request");
}

function suggestions(plan,p,h,s,frame,gaps,preferred) {
  const last=s.recovered.history.inputs[1].event;
  const step={from:h.from,event:h.event,fields:{now:frame.now},references:[s.write.payload,frame.state.value,last.payload]};
  const base=inputsFor(p,step,frame,gaps);
  const seeds=[...eventSamples(plan,step,frame,base)].filter(x=>valid(p,x));
  if (preferred) seeds.unshift({atMs:frame.now,event:preferred});
  // A request may name a field differently from the caller. Try actual
  // startup values, plus nearby alternatives. The guards still decide.
  const keys=Object.keys(h.shape);
  const more=[];
  const combine=()=>distinct(preferred?[seeds[0],...more,...seeds]:[...seeds,...more]);
  for (const key of keys.filter(k=>k==="input" || k.startsWith("input."))) for (const other of keys) if (comparable(h,key,other)) {
    const v=observed({start:args(s)},other);
    const values=typeof v==="number"?[v,v+1,v-1]:typeof v==="boolean"?[v,!v]:[v,v+"-2"];
    for (const x of seeds.slice(0,2)) for (const n of values) {
      const payload=substitute(x.event.payload,{[key]:n},["input"]);
      more.push({...x,event:{...x.event,payload}});
      if (more.length>=48) return combine();
    }
  }
  return combine();
}

export async function interventionRuns(plan,p,fresh,h,s,preferred) {
  const history=s.recovered.history,[loss,last]=history.inputs;
  requireThat(s.start.calls.length===1 && s.start.inputs.length<=8 && !s.start.emits.length &&
    s.start.inputs.slice(1).every(i=>p.machine.inputs.events.has(i.event.kind) &&
      i.event.eventId!=="during-read" && !i.event.timerId && !i.event.attemptId),
    "Need a simple startup prefix and a single write");
  const gaps=new Set();
  function next(prior,input) {
    const step=directReplyStep(p,prior?.frame,structuredClone(input),gaps);
    if (step && !step.observation.emits.length && !step.frame.timers.length) return step;
  }
  const path=[];
  for (const input of s.start.inputs) {
    const step=next(path.at(-1),input);
    requireThat(step && !path.at(-1)?.frame.pending.length,"Unexpected work before the write");
    path.push(step);
  }
  const end=path.at(-1);
  const direct=next(end,s.direct.history.inputs[0]),lost=next(end,loss);
  // If this handler reads time, let one millisecond pass before
  // delivery in both runs. Keep the read claim at its original time.
  const shifted={...last,atMs:last.atMs+1};
  const late=h.ambient.clock && lost && history.read.timeoutMs>1 && Number.isSafeInteger(shifted.atMs) &&
    next(lost,shifted);
  const waitMs=late?.observation.done && late.frame.state.tag===s.recovered.ending.tag?1:0;
  const reply=waitMs?shifted:last;
  const lookup=waitMs?late:lost && next(lost,last);
  requireThat(end.frame.pending.length===1 && direct?.observation.done && lookup?.observation.done &&
    lost.frame.state.tag===h.from && lost.frame.pending.length===1 && lost.frame.pending[0].readonly,
    "Need one live read after loss and two terminal display decisions");
  const jobs=[];
  outer: for (const i of suggestions(plan,p,h,s,lost.frame,gaps,preferred)) for (const ms of waitMs?[0,1]:[0]) {
    const input={atMs:i.atMs+ms,event:{...i.event,eventId:"during-read"}};
    if (!valid(p,input)) continue;
    const edit=next(lost,input);
    if (!edit || edit.entries[0] || !same(edit.frame.pending,lost.frame.pending)) continue;
    const after=next(edit,reply);
    if (!after?.observation.done) continue;
    jobs.push([edit,after]);
    if (jobs.length===maxTrials) break outer;
  }
  requireThat(jobs.length,"No successful caller and read pair");
  async function replay(mode,tail) {
    const steps=structuredClone([...path,...tail]);
    const crash=mode!=="direct" && history.reboots.length>0;
    const dir=crash?mkdtempSync(join(tmpdir(),"gamma-insert-")):undefined;
    const actual=[];
    try {
      // The paired trigger holds the read before the caller arrives.
      // On owner loss the recovery pump already holds that read.
      const trigger=mode==="edit" && !crash?steps.at(-1).input:undefined;
      const run=await replayEarly({...fresh,machine:observingInputs(fresh.machine,actual)},steps,trigger,{
        startMs:steps[0].input.atMs,restartFile:dir && join(dir,"desk.db")
      });
      check(same(actual,steps.map(x=>x.input)),"Changed input at the generated decision");
      checkRun(s,run,mode,h.event,waitMs);
      return run;
    } finally {if (dir) rmSync(dir,{recursive:true,force:true});}
  }
  const runs={waitMs,direct:await replay("direct",[direct]),lookup:await replay("lookup",[lost,lookup]),edits:[]};
  for (const job of jobs) runs.edits.push(await replay("edit",[lost,...job]));
  return runs;
}

export function checkInterventionRuns(s,event,runs) {
  const {direct,lookup,edits,waitMs}=runs;
  checkRun(s,direct,"direct",event,waitMs);
  checkRun(s,lookup,"lookup",event,waitMs);
  check(edits.length && edits.length<=maxTrials && same(result(direct),result(lookup)),"Missing immediate agreement");
  for (const run of edits) {
    checkRun(s,run,"edit",event,waitMs);
    check(same(run.commits.slice(0,-2),lookup.commits.slice(0,-1)),"Different prefix before the extra caller");
  }
}

export function holdsOn(s,trial,{key,other,equal,later,field,op,value}) {
  if (typeof later==="boolean") return (inserted(trial).input.atMs>s.recovered.history.inputs[0].atMs)===later;
  const vars={start:args(s),input:inserted(trial).input.event.payload,receipt:s.direct.history.inputs[0].event.payload};
  if (field) {
    const x=observed(vars,field);
    check(x!==undefined && typeof x===typeof value,"Missing observed "+field);
    return op==="="?x===value:op==="<"?x<value:op===">"?x>value:op==="<="?x<=value:op===">=" && x>=value;
  }
  const left=observed(vars,key),right=observed(vars,other);
  check(left!==undefined && typeof left===typeof right,"Missing observed caller field");
  return (left===right)===equal;
}

export function interventionProposal(h,s,{edits,lookup},preferred) {
  const keys=Object.keys(h.shape);
  const before=result(lookup);
  const payload=r=>inserted(r).input.event.payload;
  let best;
  for (const [witness,x] of edits.entries()) {
    if (same(result(x),before) || preferred && !same(payload(x),preferred.payload)) continue;
    const tests=[];
    for (const [control,y] of edits.entries()) if (same(result(y),before)) {
      if (inserted(x).input.atMs!==inserted(y).input.atMs) {
        if (same(payload(x),payload(y)) && tests.length<maxTerms)
          tests.push({later:holdsOn(s,x,{later:true}),control});
        continue;
      }
      const changed=change(payload(x),payload(y),true);
      if (!changed) continue;
      const key=keys.find(k=>wire(k)===["input",...changed.path].join("."));
      for (const other of keys) if (key && comparable(h,key,other) && tests.length<maxTerms &&
          !tests.some(x=>x.key===key && x.other===other)) {
        const fact={key,other,control};
        const equal=holdsOn(s,x,{...fact,equal:true});
        if (!holdsOn(s,y,{...fact,equal})) tests.push({...fact,equal});
      }
    }
    tests.sort((a,b)=>keys.indexOf(a.key)-keys.indexOf(b.key));
    if (!best || tests.length>best.tests.length) best={witness,tests};
  }
  return best??{tests:[]};
}
