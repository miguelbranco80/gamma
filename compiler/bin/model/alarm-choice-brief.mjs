// A fixed alarm can turn a set of running reports into one write. Show
// the rule that produced it together with the receipt and display. Only
// compress checked equations, and leave the normal summary intact when
// any link is missing, disputed or too wide.
import {acknowledgements} from "./alarm-choice-replies.mjs";
import {checkedActions} from "./caller-action-run.mjs";
import {show} from "./decision-formula-text.mjs";
import {checkedEvents} from "./event-coverage.mjs";
import {checkedRules} from "./event-replay.mjs";
import {duration,testText,valueText} from "./event-rule-text.mjs";
import {checkedFixedAlarm} from "./fixed-alarm.mjs";
import {same,wireKey} from "./load.mjs";
import {singleContrasts} from "./single-contrasts.mjs";
import {checkedStart} from "./start-replay.mjs";
import {shortWorkerCalls} from "./worker-calls.mjs";

const fits=s=>s.length<=126 && s.trim().replace(/\s+/g," ")===s;
const unchanged=x=>same(x.value,{key:x.field});
const local=x=>x.replace(/^saved\./,"");
const plain=c=>!c.unknown.length && !c.tags?.length && !c.options?.length && !c.selection &&
  !c.reply && !c.requests?.length;

// A helper can put the update test inside every field. Require the
// very same test, true copy and original fallback on every changed leaf.
function update(c,start,guard,examples) {
  const changed=c.values.filter(x=>!unchanged(x));
  if (!changed.length) return;
  const [,to]=changed[0].field.split(".");
  if (!to || !same(changed.map(x=>x.field).sort(),
      start.values.map(x=>x.field).filter(f=>f.startsWith("saved."+to+".")).sort())) return;
  let input, choice;
  for (const {field,value} of changed) {
    const [,dest,name,extra]=field.split(".");
    if (dest!==to || !name || extra) return;
    const term=value.formula;
    if (term && (term[0]!=="ite" || term[2]?.[0]!=="field" || term[3]?.[0]!=="field" ||
        term[3][1]!==field)) return;
    const src=term ? term[2][1] : value.key;
    if (!src || !term && !same(value,{key:src})) return;
    if (!input) {
      input=src.split(".").slice(0,-1).join(".");
      choice=term?.[1];
    }
    if (!/^input\.\w+$/.test(input) || src!==input+"."+name || !same(choice,term?.[1])) return;
  }
  // A projection of a larger input is not a whole-record copy. Check
  // the complete shape on the actual caller and stored record as well.
  const keys=changed.map(v=>wireKey(v.field.split(".")[2])).sort();
  if (!examples.every(x=>{
    const record=x.inputs.at(-1).event.payload?.[wireKey(input.slice(6))];
    return same(Object.keys(record??{}).sort(),keys) &&
      same(Object.keys(x.prior.value?.[wireKey(to)]??{}).sort(),keys);
  })) return;
  // Show both record names, including a different saved record if
  // the incoming value is compared with another channel.
  let test;
  if (choice && !guard.length && choice[1]?.[0]==="field" && choice[2]?.[0]==="field")
    test={op:choice[0],left:choice[1][1],right:choice[2][1]};
  else if (!choice && guard.length===1) test=guard[0];
  if (!test?.left?.startsWith(input+".") || !test.right?.startsWith("saved.") ||
      !["<","<=",">",">="].includes(test.op)) return;
  return {input,text:to+" if "+testText({...test,right:local(test.right)},true)};
}

function opening(start,calls,alarm,live) {
  const {state,dates,delayMs}=alarm, date=dates[0]?.key;
  if (dates.length!==1 || !same(start.arm,{event:alarm.alarm,delayMs}) ||
      start.condition || start.queue || !plain(start) || !start.entered || start.to!==state ||
      !start.values.some(x=>x.field===date && same(x.value,{key:"now",delta:delayMs})) ||
      !start.values.every(x=>x.field===date || same(x.value,{literal:0}))) return;
  const names=start.values.map(x=>local(x.field).split(".")[0]);
  if (names.some(x=>["now","start","open","A","B","C"].includes(x))) return;
  let input,clock;
  const changes=[],ends=[];
  for (const {claim:{cells,event},examples} of calls) {
    const [yes,no]=cells, tests=yes?.condition?.all;
    if (cells.length!==2 || !tests || !same(no.condition,{otherwise:[tests]}) ||
        no.entered || no.terminal || no.to!==state || !no.values.every(unchanged) ||
        cells.some(c=>!plain(c) || c.queue || c.arm)) return;
    const at=tests.find(t=>t.left==="now" && t.right===date);
    if (!at || clock && !same(clock,at)) return;
    clock=at;
    const rest=tests.filter(t=>t!==at);
    if (yes.entered && yes.terminal && !rest.length && !yes.values.length) {
      ends.push(event+" → "+yes.to);
      continue;
    }
    if (yes.entered || yes.terminal || yes.to!==state) return;
    const copy=update(yes,start,rest,examples);
    if (!copy || input && input!==copy.input) return;
    input=copy.input;
    changes.push(event+" → "+copy.text+".");
  }
  if (!changes.length || names.includes(input.slice(6)) ||
      ["start","now","open"].includes(input.slice(6))) return;
  const later=live.filter(tag=>tag!==state);
  if (later.length!==2) return;
  return [
    state+" · Saved values start at 0 except "+local(date)+" = open + "+duration(delayMs)+
      ". "+alarm.alarm+" stays due then across restarts. It may fire late.",
    "Only if "+testText({...clock,right:local(date)})+" · "+[...ends,"Copy "+input+" as below"].join(". ")+
      ". Else keep data. "+later.join(" and ")+" ignore callers.",
    changes.join(" ")
  ];
}

// Introduce local names for whole subexpressions of the choice. Never
// reassociate a sum or silently identify two different grouping orders.
function payload(timer) {
  const [yes,no]=timer.cells;
  const test=yes?.calculation?.test, when=yes?.condition?.rule;
  if (timer.cells.length!==2 || !test || !["<","<=",">",">="].includes(test[0]) ||
      !test.slice(1).every(t=>["+","-","*","/"].includes(t?.[0])) ||
      when?.length!==1 || !same(no.condition,{rule:[["not",when[0]]]}) ||
      !plain(yes) || !plain(no) || !yes.entered || !no.entered || !no.terminal || no.queue || no.values.length ||
      yes.terminal || yes.queue?.kind!=="write" || no.arm || yes.arm) return;
  const stored=yes.values.filter(x=>/^saved\.\w+$/.test(x.field));
  const sent=yes.values.filter(x=>/^sent\.\w+\.\w+$/.test(x.field));
  const ms=yes.values.find(x=>x.field==="timeout")?.value.literal;
  if (!stored.length || stored.length!==sent.length || stored.length*2+1!==yes.values.length ||
      !Number.isSafeInteger(ms)) return;
  const key=sent[0].field.split(".")[1], operation=yes.queue.operation;
  const simplify=x=>!Array.isArray(x) ? x : x[0]==="field" ? ["field",local(x[1]),x[2]] : x.map(simplify);
  const defs=test.slice(1);
  if (same(defs[1],when[0][1]?.[1])) defs.reverse();
  const alias=i=>String.fromCharCode(65+i);
  function replace(term) {
    if (!Array.isArray(term)) return term;
    const i=defs.findIndex(x=>same(term,x));
    return i===-1 ? term.map(replace) : ["field",alias(i),"number"];
  }
  const names=[],copies=[],choices=[];
  if (show(replace(when[0])).length>42 && ["+","-","*","/"].includes(when[0][1]?.[0])) defs.push(when[0][1]);
  for (const {field,type,value} of stored) {
    const name=field.slice(6);
    if (!sent.some(x=>x.field==="sent."+key+"."+name && x.type===type && same(x.value,value))) return;
    names.push(name);
    if (same(value,{key:"start."+name})) copies.push(value.key);
    else {
      if (value.flag || value.word || value.date) return;
      const text=value.formula ? show(replace(value.formula)) : valueText(value,type);
      choices.push(name+" = "+text+".");
    }
  }
  if (copies.length) choices.unshift(copies.join(", ")+".");
  const fields=choices.join(" ");
  const lines=[timer.event+" · A = "+show(simplify(defs[0]))+". B = "+show(simplify(defs[1]))+"."];
  if (defs[2]) lines.push("C = "+show(simplify(defs[2]))+".");
  lines[lines.length-1]+=" "+show(replace(when[0]))+" → "+yes.to+" + queue. Else "+no.to+".";
  lines.push("Queue "+operation+"("+key+") · "+fields);
  return {lines,key,operation,names,copies,state:yes.to,ms};
}

export function alarmChoiceBrief(report,digest) {
  const e=report.evidence;
  if (report.files.length!==1 || report.status!=="analyzed" || !digest || e.currentInduction?.digest!==digest ||
      e.recovery || e.currentExecutions?.program?.digest!==digest || e.currentExecutions.program.ignoredEnforcements!==0 ||
      e.orders?.differences?.length || e.fixedAlarm?.status!=="proved" || e.recordAgreement ||
      e.messagePairs || e.eventOpening || singleContrasts.some(({key})=>e[key+"Contrast"]?.status==="sampled") ||
      [e.receiptPaths,e.reopenedReceipts].some(r=>r?.samples?.some(x=>x.difference))) return [];
  const alarm=checkedFixedAlarm(e.fixedAlarm,digest), start=checkedStart(e.startRules,digest)?.claim;
  if (!alarm || !start?.direct || start.cells.length!==1 || start.boundary || start.writer || start.assignment) return [];
  const coverage=checkedEvents(e,digest), actions=checkedActions(e.callerActions,digest);
  if (!actions || coverage?.totals.alarms!==1 || coverage.totals.complete!==coverage.totals.handlers ||
      actions.rows.some(r=>r.kind!==(r.state===alarm.state?"handler":"ignore"))) return [];
  const rows=checkedRules(e.eventRules,digest,{direct:true});
  if (rows.length!==coverage.rows.length || rows.some(r=>!r.complete || r.examples.length!==r.targets ||
      r.claim.state!==alarm.state || r.claim.boundary || r.claim.outside || r.claim.deferredFrom ||
      !r.claim.cells.every((c,i)=>(c.calculation?.cases??[{}]).every((_,j)=>r.examples.some(e=>
        e.index===c.index && e.target.i===i && (!c.calculation || e.target.part===j)))))) return [];
  const timer=rows.find(r=>r.claim.timer)?.claim;
  if (!timer || timer.event!==alarm.alarm || timer.delayMs!==alarm.delayMs) return [];
  const result=payload(timer);
  if (!result || !shortWorkerCalls(report) || e.workerCalls.writes.length!==1 ||
      e.workerCalls.writes[0].operation!==result.operation || e.workerCalls.writes[0].upperBound!==1) return [];
  for (const {state,request} of rows.find(r=>r.claim.timer).examples) {
    if (state.tag===result.state && (!request || request.kind!==result.operation ||
        !same(request.payload,{[wireKey(result.key)]:state.value}))) return [];
  }
  const calls=rows.filter(r=>!r.claim.timer);
  if (!same(actions.callers.toSorted(),calls.map(c=>c.event).sort())) return [];
  const prefix=opening(start.cells[0],calls,alarm,actions.live);
  if (!prefix) return [];
  const examples=[...e.startRules.examples,...rows.flatMap(r=>r.examples)];
  const ending=acknowledgements(e,digest,coverage,actions,result,examples);
  if (!ending) return [];
  const lines=[...prefix,...result.lines,...ending];
  return lines.length<=9 && lines.every(fits) ? lines : [];
}
