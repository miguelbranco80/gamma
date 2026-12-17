// Compose two checked results from the same generated build. A read on
// the initial state must follow from the assignments, never from plugging
// the observed SQLite values into the display.
import {evaluate} from "./decision-rule.mjs";
import {assignmentLines,duration} from "./event-rule-text.mjs";
import {requireThat,same,wireKey} from "./load.mjs";
import {answerText,checkedAnswers} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkedStart} from "./start-replay.mjs";

const wire=key=>key.split(".").map(wireKey).join(".");
const scalar=(x,type)=>{
  if (Object.hasOwn(x,"literal")) return x.literal;
  if (x.from) return ["field",x.from,type];
  requireThat(x.calc,"Non-scalar initial expression");
  return x.calc;
};

function assigned(x,type) {
  if (x.formula) return {calc:x.formula};
  if (x.word) return {join:x.word[2].map(v=>typeof v==="string"?{literal:v}:{from:v[1]})};
  if (x.flag) {
    const sort=type==="Bool"?"boolean":type==="String"?"string":"number";
    const branch=v=>scalar(assigned(v,type),sort);
    return {calc:["ite",["field",x.flag,"boolean"],branch(x.yes),branch(x.no)]};
  }
  if (x.key) return x.delta ? {calc:[x.delta<0?"-":"+",["field",x.key,"number"],Math.abs(x.delta)]} :
    {from:x.key.replace(".#Some",".value")};
  requireThat(Object.hasOwn(x,"literal"),"Unknown initial assignment");
  return {literal:x.literal};
}

// Read paths use generated wire names. State equations use Gamma names.
// A whole-record reference needs every member, including nested options.
function initialFormula(cell,formula) {
  const paths=new Map();
  let budget=512;
  for (const {field,value,type} of cell.values) paths.set(wire(field),assigned(value,type));
  for (const {field,kind,from,values,leaves} of cell.options) {
    const key=wire(field);
    if (kind==="build") {
      for (const {suffix,value,type} of values) paths.set(key+".value"+wire(suffix),assigned(value,type));
      paths.set(key,{tag:"Some",payload:saved(key+".value")});
    } else paths.set(key,kind==="none"?{tag:"None"}:kind==="copy"?{from}:{tag:"Some",payload:{from}});
    for (const [suffix] of leaves??[]) paths.set(key+".value"+wire(suffix),
      {from:from+(kind==="copy"?".value":"")+suffix});
  }
  for (const {field,tag,from,leaves} of cell.tags??[]) {
    paths.set(wire(field),{tag,...from && {payload:{from}}});
    for (const [suffix] of leaves??[]) paths.set(wire(field+".value"+suffix),{from:from+suffix});
  }
  for (const field of cell.unknown) paths.set(wire(field),undefined);
  function saved(key) {
    requireThat(--budget>=0,"Initial read too large");
    if (paths.has(key)) {
      const x=paths.get(key);
      requireThat(x,"Initial read needs an unresolved field");
      return x;
    }
    const names=new Set();
    for (const [path,x] of paths) {
      if (key.startsWith(path+".") && x?.from) return {from:x.from+key.slice(path.length)};
      if (path.startsWith(key+".")) names.add(path.slice(key.length+1).split(".")[0]);
    }
    requireThat(names.size,"Missing initial field");
    return {record:Array.from(names,name=>({name,value:saved(key+"."+name)}))};
  }
  function replace(x) {
    if (!Array.isArray(x)) return x;
    if (x[0]==="field") return scalar(saved(x[1]),x[2]);
    return x.map(replace);
  }
  function visit(x) {
    if (x.from) return saved(x.from);
    if (Object.hasOwn(x,"literal")) return x;
    if (x.calc) {
      const calc=replace(x.calc);
      // Fold a closed calculation only. No example arguments or clock.
      const literal=evaluate(calc,{});
      return literal===undefined?{calc}:{literal};
    }
    if (x.join) return {join:x.join.map(visit)};
    if (x.record) return {record:x.record.map(({name,value})=>({name,value:visit(value)}))};
    if (x.tag) return {tag:x.tag,...x.payload && {payload:visit(x.payload)}};
    const source=saved(x.match);
    if (source.from) return {match:source.from,cases:x.cases.map(({tag,value})=>({tag,value:visit(value)}))};
    const arm=x.cases.find(a=>a.tag===source.tag);
    requireThat(arm,"Unknown initial constructor");
    if (source.payload) paths.set(x.match+".value",source.payload);
    return visit(arm.value);
  }
  const result=visit(formula);
  requireThat(JSON.stringify(result).length<=32768,"Initial result too large");
  return result;
}

export function checkedInitial(e,digest) {
  const r=checkedStart(e.startRules,digest);
  if (!r?.claim.direct || r.claim.cells.length!==1 || e.currentExecutions?.status==="disagreement" ||
      e.currentInduction?.status==="contradicted" || e.currentInduction?.digest && e.currentInduction.digest!==digest ||
      e.currentExecutions?.program?.digest && e.currentExecutions.program.digest!==digest) return;
  const [cell]=r.claim.cells,[example]=r.examples;
  if (!cell.entered || cell.index!==0 || cell.condition || example.state.tag!==cell.to ||
      r.claim.writer!==example.caller?.writer || example.caller?.waiting) return;
  const reads=[];
  for (const {view,arms} of checkedAnswers(e.readSafety,digest)) {
    const arm=arms.find(a=>a.state===cell.to);
    if (!arm || !Object.hasOwn(example.views,view)) continue;
    const source=arm.evidence.formula;
    if (!r.examples.every(x=>Object.hasOwn(x.views,view) && same(readAnswer(source,x.state),x.views[view]))) return;
    let formula;
    try { formula=initialFormula(cell,source); }
    catch { continue; } // A partial state equation may not determine this view.
    for (const x of r.examples) {
      const {init:start,atMs:now}=x.input;
      if (!same(readAnswer(formula,{},{start,now}),x.views[view])) return;
    }
    reads.push({view,formula,text:answerText(formula)});
  }
  return {cell,reads,example,line:r.claim.line,boundary:r.claim.boundary,
    ...r.claim.assignment && {assignment:r.claim.assignment,queue:queueSummary(cell,r.examples)}};
}

// Only the option copy is a general rule. Equal states of one pair
// are a reason to look at the remaining work, even when an outgoing
// request or the local queue still contains that work.
function queueSummary(cell,[one,two]) {
  const second=part=>part.options?.find(o=>o.kind==="copy" && o.from==="start.tail");
  const copy=second(cell);
  if (copy) return "Every committed Writer start saves the optional second item in "+
    copy.field.replace(/^saved(?=\.|$)/,"next")+".";
  if (same(one.state,two.state)) {
    const q=cell.requests[0];
    return "One and two items gave the same Writer state in SQLite. "+
      (second(q) ? "The request still includes the second item." : "Check how the Writer finds the second caller.");
  }
  return "Check how the Writer keeps track of the second caller. The two SQLite starts gave different states.";
}

export function initialLines(e,digest) {
  const row=checkedInitial(e,digest);
  if (!row) return [];
  const {cell:c,line,boundary,reads,assignment:a}=row;
  const lines=["Proved initial state for every start that commits · L"+line+"."+
    (a?" Three SQLite assignments checked.":" One SQLite example checked."),
    ...a?["  "+a.name+" v"+a.version+" queued "+a.operation+". Reopened one item and two items in both orders.",
      "  The queue supplies batch, head and tail. Caller replies were scripted.","  "+row.queue]:[],
    "  "+(c.terminal?"Finish in ":"Enter ")+c.to+". "+
    (c.arm?"Arm "+c.arm.event+" in "+duration(c.arm.delayMs)+".":"Arm no timer.")+
    (c.requests.length?"":" Queue no request.")];
  for (const text of assignmentLines(c,!!a)) lines.push("  "+text);
  for (const {view,text} of reads) lines.push("  Initial "+view+" = "+(text.length<=2048?text:"see the checked read and startup equations")+".");
  for (const q of c.requests) {
    lines.push("  Queue "+q.queue.operation+" ("+q.queue.kind+") · L"+q.queue.line+".");
    for (const text of assignmentLines(q,!!a)) lines.push("    "+text);
  }
  lines.push("  Start fields include init-only arguments. The clock is in milliseconds.",
    "  Checks or evaluation errors can prevent creation."+
    (c.requests.length?" Delivery is separate.":""));
  if (boundary?.emits) lines.push("  Host emissions are checked on the example only.");
  return lines;
}
