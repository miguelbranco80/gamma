// Shorten equations only after the source proof and the SQLite examples.
// A grouped record accounts for *every* argument and stored field. Keep
// differing requests distinct, even if their destinations are the same.
import {show} from "./decision-formula-text.mjs";
import {arms} from "./event-calculations.mjs";
import {checkedRules} from "./event-replay.mjs";
import {duration,testText,valueText} from "./event-rule-text.mjs";
import {same} from "./load.mjs";

const fits=x=>x.length<=126 && x.trim().replace(/\s+/g," ")===x;
const invert={"==":"!=","!=":"==","<":">=","<=":">",">":"<=",">=":"<"};
const visible=c=>!c.unknown.length && !c.selection && !c.tags?.length && !c.values.some(v=>v.value.flag) &&
  (!c.options?.length || !c.queue && c.options.every(v=>v.kind==="copy" && v.field===v.from));

function witnessed({claim,complete,examples,targets}) {
  return complete && !claim.boundary && examples.length===targets && claim.cells.every((c,i)=>
    visible(c) && (c.calculation?.cases??[{}]).every((_,j)=>examples.some(e=>
      e.index===c.index && e.target.i===i && (!c.calculation || e.target.part===j))));
}

function record(cell) {
  if (!cell.entered || cell.arm || cell.queue?.kind!=="write") return;
  const stored=cell.values.filter(v=>/^saved\.\w+$/.test(v.field));
  const sent=cell.values.filter(v=>/^sent\.\w+\.\w+$/.test(v.field));
  const timeout=cell.values.find(v=>v.field==="timeout")?.value.literal;
  const cutoff=cell.values.find(v=>v.field==="safeUntil")?.value;
  if (!sent.length || stored.length!==sent.length || sent.length*2+1+Number(!!cutoff)!==cell.values.length ||
      !Number.isSafeInteger(timeout)) return;
  const root=sent[0].field.split(".")[1], names=stored.map(v=>v.field.slice(6));
  const paired=names.map(name=>sent.find(v=>v.field==="sent."+root+"."+name));
  if (paired.some((v,i)=>v?.type!==stored[i].type)) return;
  const schema={names,root,types:stored.map(v=>v.type),to:cell.to,operation:cell.queue.operation,cutoff};
  return {schema,timeout,saved:stored,sent:paired};
}

function condition(active,other) {
  const yes=active.condition,no=other.condition;
  if (yes?.rule) return show(["and",...yes.rule]);
  if (yes?.all) return yes.all.map(t=>testText(t)).join(" and ");
  if (no?.all && same(yes?.otherwise,[no.all]) && no.all.every(t=>invert[t.op]))
    return no.all.map(t=>testText({...t,op:invert[t.op]})).join(" or ");
}

function heading(claim,active,other,alarm) {
  const {state,event}=claim, prefix=state+" + "+event+" · ";
  if (!other) return !active.condition && [prefix+"enter "+active.to+"."];
  if (other.queue || other.to!==state || other.terminal ||
      other.values.some(v=>!same(v.value,{key:v.field}))) return;
  const guard=condition(active,other);
  if (!guard) return;
  const keep=other.values.length || other.options?.length ? " with saved" : "";
  const alt=other.entered ? "reenter"+keep+(other.arm ?
    ", rearm "+other.arm.event+" in "+duration(other.arm.delayMs) : "") :
    "stay"+keep+(alarm ? " and keep the timer" : "");
  const start=prefix+guard+" → "+active.to+".", end="Else "+alt+".";
  return fits(start+" "+end) ? [start+" "+end] : [start,end];
}

// Bind whole arithmetic expressions, never text fragments. Field names
// remain qualified so local labels cannot shadow an input or a literal.
function abbreviate(test,rows) {
  const expressions=new Map(), fields=new Set();
  const arithmetic=["+","-","*","/"];
  function visit(x,direct=false) {
    if (!Array.isArray(x)) return;
    if (arithmetic.includes(x[0])) expressions.set(JSON.stringify(x),x);
    else if (direct && x[0]==="field" && x[2]==="number" && x[1].length>=12) {
      if (fields.has(x[1])) expressions.set(JSON.stringify(x),x);
      fields.add(x[1]);
    } else x.slice(1).forEach(v=>visit(v,direct));
  }
  for (const row of rows) for (const {value} of row) visit(value.formula);
  visit(test,true);
  const input=x=>Array.isArray(x) && (x[0]==="field" ? x[1].startsWith("input.") : x.slice(1).some(input));
  const keys=[...expressions.keys()].sort((a,b)=>Number(input(expressions.get(a)))-Number(input(expressions.get(b))));
  const defs=[], labels=new Map();
  for (const key of keys.slice(0,6)) {
    const name=String.fromCharCode(65+labels.size);
    labels.set(key,name);
    const line=name+(keys.length>2?"=":" = ")+show(expressions.get(key))+".";
    if (defs.length && fits(defs.at(-1)+" "+line)) defs[defs.length-1]+=" "+line;
    else defs.push(line);
  }
  function replace(x) {
    if (!Array.isArray(x)) return x;
    const label=labels.get(JSON.stringify(x));
    return label ? ["field",label,"number"] : x.map(replace);
  }
  const text=x=>show(replace(x));
  return {defs,text};
}

function group(row,timer) {
  const {claim}=row;
  const active=claim.cells.find(c=>c.calculation), other=claim.cells.find(c=>c!==active);
  if (claim.timer || !active || claim.cells.length>2 || !witnessed(row)) return;
  const call=record(active);
  if (!call) return;
  const {names,operation,root,cutoff}=call.schema;
  let alarm,clock;
  if (timer) {
    const {cells,event,delayMs}=timer.claim;
    if (!witnessed(timer) || cells.length!==1 || cells[0].condition || cells[0].calculation ||
        !Number.isSafeInteger(delayMs)) return;
    alarm=record(cells[0]);
    if (!alarm || !same(call.schema,alarm.schema)) return;
    clock=event+" alarm "+duration(delayMs);
  }
  const lines=heading(claim,active,other,alarm);
  if (!lines) return;
  const rows=[call.saved,call.sent,...alarm?[alarm.saved,alarm.sent]:[]];
  const copies=[],positions=[];
  for (const [i,name] of names.entries()) {
    if (rows.every(row=>same(row[i].value,{key:"start."+name}))) copies.push(name);
    else positions.push(i);
  }
  const {test}=active.calculation;
  const {defs,text}=abbreviate(test,rows);
  const tuple=xs=>"("+xs.join(", ")+")";
  const fields=[copies.length && copies.join(", ")+" from start",tuple(positions.map(i=>names[i]))].filter(Boolean).join(" + ");
  const values=(entries,take)=>tuple(positions.map(i=>{
    const {type,value}=entries[i], pair=arms(value);
    if (take!==undefined && same(value.formula,test)) return String(take);
    return pair ? text(take ? pair.yes : pair.no) : value.formula ? text(value.formula) : valueText(value,type);
  }));
  const choice=entries=>{
    const yes=values(entries,true),no=values(entries,false);
    return yes===no ? yes : yes+" if "+text(test)+", else "+no;
  };
  const agrees=x=>x.saved.every((v,i)=>same(v.value,x.sent[i].value));
  const timeout="Timeout "+duration(call.timeout)+(alarm && alarm.timeout!==call.timeout ?
    " on "+claim.event+", "+duration(alarm.timeout)+" on "+timer.event : "")+"."+
    (cutoff ? " Safe until "+valueText(cutoff,"Instant")+"." : "");
  const dest=operation+"."+root;
  const when=other ? "On match " : "";
  lines.push(...defs);
  if (agrees(call) && (!alarm || agrees(alarm))) {
    lines.push(when+(when?"take ":"Take ")+choice(call.saved)+".");
    const last=(alarm?"Both save":"Save")+" and queue "+dest+" "+fields+". "+timeout;
    const alarmLine=alarm && clock+" → "+active.to+" "+values(alarm.saved)+".";
    if (alarmLine && fits(alarmLine+" "+last)) lines.push(alarmLine+" "+last);
    else lines.push(...alarm?[alarmLine,last]:[last]);
  } else {
    lines.push(when+(when?"save ":"Save ")+choice(call.saved)+".",when+(when?"queue ":"Queue ")+choice(call.sent)+".");
    if (alarm) {
      const label=clock+" → "+active.to+". Save "+values(alarm.saved)+". Queue "+values(alarm.sent)+".";
      if (fits(lines.at(-1)+" "+label)) lines[lines.length-1]+=" "+label;
      else lines.push(label);
    }
    lines.push("Stored and "+dest+" fields · "+fields+". "+timeout);
  }
  if (lines.every(fits)) return {state:claim.state,event:claim.event,operation,timer:timer?.event,lines};
}

export function calculationGroups(report,digest) {
  const rows=checkedRules(report,digest);
  if (!rows.length || report.truncated || rows.length!==report.rows.length) return [];
  return rows.flatMap(row=>{
    const timers=rows.filter(r=>r.state===row.state && r.claim.timer);
    const result=timers.length<=1 && group(row,timers[0]);
    return result ? [result] : [];
  });
}

export function calculationLines(report,digest) {
  return calculationGroups(report,digest).flatMap(g=>g.lines);
}
