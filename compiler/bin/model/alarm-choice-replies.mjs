// Join a queued record with an unambiguous write / read chain. Require
// matching payloads, all reply guards, and the whole public projection.
import {duration} from "./event-rule-text.mjs";
import {same} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkedRemoteRules} from "./remote-rules.mjs";

const sorted=items=>items.toSorted();
const empty=c=>c.terminal && !c.queue && !c.values.length;

function board(e,digest,coverage,actions,finish,examples) {
  const [answer,more]=checkedAnswers(e.readSafety,digest);
  if (!answer || more || !same(coverage.declaredReads,[answer.view]) ||
      !same(sorted(answer.arms.map(a=>a.state)),sorted([...actions.live,...actions.finals]))) return;
  const labels=[];
  let phase,pick;
  for (const {state,evidence:{formula}} of answer.arms) {
    if (formula.record?.length!==2) return;
    const label=formula.record.find(x=>typeof x.value.literal==="string");
    const option=formula.record.find(x=>x!==label);
    if (!label || phase && phase!==label.name || pick && pick!==option.name ||
        !same(option.value,state===finish?{tag:"Some",payload:{from:"saved"}}:{tag:"None"})) return;
    phase=label.name;
    pick=option.name;
    if (label.value.literal!==state) labels.push(state+" → "+JSON.stringify(label.value.literal));
  }
  if (!examples.every(x=>{
    const arm=answer.arms.find(a=>a.state===x.state.tag);
    return arm && same(readAnswer(arm.evidence.formula,x.state),x.views?.[answer.view]);
  })) return;
  const v=answer.view+".";
  return v+phase+" = state name"+(labels.length?", except "+labels.join(", "):"")+
    ". "+v+pick+" = Some(saved) only in "+finish+". Else None.";
}

function receipt(cells,names) {
  const [yes,no]=cells, tests=yes.condition?.all;
  if (!tests || !same(no.condition,{otherwise:[tests]}) || !empty(no) || !yes.terminal || yes.queue ||
      !tests.every(t=>t.op==="==" && t.right==="saved."+t.left.slice(6)) ||
      !same(sorted(tests.map(t=>t.left)),sorted(names.map(x=>"input."+x))) ||
      !same(sorted(yes.values.map(x=>x.field)),sorted(names.map(x=>"saved."+x))) ||
      !yes.values.every(v=>same(v.value,{key:"input."+v.field.slice(6)}))) return;
  return {finish:yes.to,otherwise:no.to};
}

function lookup(c,names,copies) {
  if (c.queue?.kind!=="read" || c.terminal || c.values.length!==names.length+2 ||
      !names.every(n=>c.values.some(v=>v.field==="saved."+n && same(v.value,{key:v.field})))) return;
  const arg=c.values.find(v=>/^sent\.\w+$/.test(v.field));
  const ms=c.values.find(v=>v.field==="timeout")?.value.literal;
  if (!arg || !Number.isSafeInteger(ms) || !copies.includes(arg.value.key) ||
      !same(arg.value,{key:"start."+arg.field.slice(5)})) return;
  const op=c.queue.operation;
  return {op,state:c.to,text:op+"("+arg.field.slice(5)+" = "+arg.value.key+")",ms};
}

export function acknowledgements(e,digest,coverage,actions,{names,key,state,operation,ms,copies},examples) {
  const rows=checkedRemoteRules(e.remoteRules,digest);
  if (rows.length!==coverage.declaredReplies || rows.some(r=>!r.complete || r.claim.boundary ||
      r.claim.peer || r.claim.taskStop || r.claim.cells.some(c=>!c.entered || c.arm || c.unknown.length ||
      c.requests?.length || c.selection || c.reply || c.tags?.length || c.options?.length))) return;
  let chain,match;
  const verified=[],start=[],repeat=[],outcomes=new Map(),seen=new Set();
  const first=r=>Number(r.claim.state!==state);
  for (const {claim} of rows.toSorted((a,b)=>first(a)-first(b))) {
    const {cells,event}=claim, [op,tag]=event.split("::");
    const call=op===operation;
    const add=(to,label)=>{
      if (!outcomes.has(to)) outcomes.set(to,[]);
      outcomes.get(to).push(label);
    };
    if (!call && !chain || claim.state!==(call?state:chain.state) || !call && op!==chain.op ||
        !tag || tag==="Mismatch" || seen.has(tag) && tag!=="TimedOut") return;
    seen.add(tag);
    if (cells.length===2) {
      const pair=receipt(cells,names);
      if (!pair || match && !same(match,pair)) return;
      match=pair;
      verified.push(tag);
    } else if (cells.length===1 && !cells[0].condition) {
      const [cell]=cells;
      if (empty(cell)) add(cell.to,tag);
      else {
        const read=lookup(cell,names,copies);
        if (!read || chain && !same(chain,read)) return;
        chain=read;
        (call?start:repeat).push(tag);
      }
    } else return;
  }
  if (!chain || chain.ms!==ms || chain.state===state || !match || !same(repeat,["TimedOut"]) ||
      !start.includes("TimedOut") || !start.includes("UncertainCrash") ||
      !same(sorted(e.workerCalls.reads),[chain.op])) return;
  if (!outcomes.has(match.otherwise)) outcomes.set(match.otherwise,[]);
  outcomes.get(match.otherwise).unshift("Mismatch");
  const screen=board(e,digest,coverage,actions,match.finish,[...examples,...rows.flatMap(r=>r.examples)]);
  if (!screen) return;
  return [
    start.join(", ")+" → "+chain.state+". Queue "+chain.text+". Repeat on timeout. Timeouts "+duration(ms)+" from dispatch.",
    verified.join(", ")+" → "+match.finish+" if all fields match saved "+key+". "+
      [...outcomes].map(([state,tags])=>tags.join(", ")+" → "+state+".").join(" "),
    screen
  ];
}
