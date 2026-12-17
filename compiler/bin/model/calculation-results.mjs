// Connect a checked write to the response visible after every reply.
// A reply may echo only some fields. Check against what was stored,
// which is allowed to differ from the record queued for the service.
import {same} from "./load.mjs";
import {checkedAnswers} from "./read-answers.mjs";
import {readAnswer} from "./read-formula.mjs";
import {checkedAssignments} from "./reply-assignments.mjs";
import {checkedCoverage} from "./reply-coverage.mjs";
import {checkedTables} from "./reply-table-run.mjs";

const quote=JSON.stringify;
const keys=xs=>[...new Set(xs)].sort();
const leaf=x=>x.split(".").at(-1);
const suffix=x=>x.split("::").at(-1);
const rowKey=({condition,state,terminal})=>({condition,state,terminal});

function echo(entry,assignment,names) {
  const [yes,no]=entry.cells, tests=yes.condition?.all;
  if (!tests?.length || !same(no.condition,{otherwise:[tests]}) ||
      !tests.every(t=>t.op==="==" && names.includes(leaf(t.left)) &&
        t.left==="input."+leaf(t.left) && t.right==="saved."+leaf(t.left))) return;
  const {claim,copies}=assignment;
  if (claim.timer || claim.event!==entry.event || claim.line!==entry.line || claim.cells.length!==2 ||
      copies[1].length || !claim.cells.every((c,i)=>!c.unknown.length && c.entered && c.terminal &&
        c.to===entry.cells[i].state && same(c.condition,entry.cells[i].condition))) return;
  const fields=keys(tests.map(t=>leaf(t.left)));
  const missing=names.filter(x=>!fields.includes(x));
  return suffix(entry.event)+" → "+quote(yes.value)+" if "+fields.join(", ")+
    " match the stored values. Otherwise "+quote(no.value)+"."+
    (missing.length?" Skips "+missing.join(", ")+".":"");
}

function replies(entries) {
  const groups=new Map();
  for (const {cells:[c],event} of entries) {
    if (!groups.has(c.value)) groups.set(c.value,[]);
    groups.get(c.value).push(suffix(event));
  }
  return Array.from(groups,([value,tags])=>tags.join(", ")+" → "+quote(value)+".").join(" ");
}

// Where a success field is a constant the second literal table
// replaces a copy. Every other state must show the same zero values.
function details({view,fields,table,matched,cards,assignment}) {
  const copies=assignment.copies[0], lines=[];
  let used=0;
  for (const name of fields) {
    const get=state=>cards.get(state).get(name);
    for (const state of cards.keys()) if (state!==matched.state && get(state)?.literal!==0) return;
    const value=get(matched.state);
    if (value?.from==="saved."+name) {
      const copy=copies.find(x=>x.view===view && same(x.to,[name]) && !x.some);
      if (copy?.field!==value.from || !same(copy.value,{key:value.from})) return;
      used++;
      lines.push(name);
    } else {
      if (!Number.isSafeInteger(value?.literal) || !table.has(name)) return;
      lines.push(name+" = "+value.literal);
    }
  }
  if (!used || used!==copies.length) return;
  const values=used===fields.length?"stored "+lines.join(", "):
    lines.map((line,i)=>line===fields[i]?"stored "+line:line).join(", ");
  return quote(matched.value)+" shows "+values+". Else "+(fields.length===2?"both":"all")+" 0.";
}

export function calculationResults(e,digest,start,active,examples) {
  const {operation}=active.queue, state=active.to;
  const [version,extra]=checkedAnswers(e.readSafety,digest);
  const coverage=checkedCoverage(e.replyCoverage,digest,e);
  const tables=checkedTables(e.replyTables,digest);
  const [assignment,other]=checkedAssignments(e.replyAssignments,digest);
  if (!version || extra || e.readSafety.versions.length!==1 || !coverage || coverage.totals.open ||
      !assignment || other || assignment.state!==state || !tables.length) return;
  const {view,arms}=version, cards=new Map(), formulas=new Map();
  const expected=keys([...start.reactions.live,...start.reactions.finals]);
  if (!same(arms.map(a=>a.state).sort(),expected)) return;
  for (const arm of arms) {
    const {formula}=arm.evidence;
    if (!formula.record) return;
    cards.set(arm.state,new Map(formula.record.map(x=>[x.name,x.value])));
    formulas.set(arm.state,formula);
  }
  for (const sample of [...examples,...assignment.examples]) {
    const formula=formulas.get(sample.state.tag);
    if (!formula || !same(readAnswer(formula,sample.state),sample.views?.[view])) return;
  }
  const table=new Map(), fields=[...cards.get(state).keys()];
  const label=fields.find(k=>typeof cards.get(state).get(k).literal==="string");
  if (!label || fields.length<3 || ![...cards.values()].every(c=>typeof c.get(label)?.literal==="string" &&
      same(keys(c.keys()),keys(fields)))) return;
  const value=tag=>cards.get(tag)?.get(label)?.literal;
  for (const t of tables) {
    const {to}=t.field, [name]=to;
    if (to.length!==1 || t.field.view!==view || t.state!==state || t.operation!==operation ||
        !fields.includes(name) || table.has(name) || !t.entries.every(x=>x.event.startsWith(operation+"::") &&
          x.cells.every(c=>c.terminal && c.value===cards.get(c.state)?.get(name)?.literal))) return;
    table.set(name,t.entries);
  }
  const entries=table.get(label);
  if (!entries || !same(keys(entries.flatMap(t=>t.cells.map(c=>c.state))),keys(start.reactions.finals))) return;
  const routes=xs=>xs.map(x=>[x.event,x.cells.map(rowKey)]);
  for (const xs of table.values()) if (!same(routes(xs),routes(entries))) return;
  const labels=entries.map(x=>x.event);
  if (keys(labels).length!==labels.length || coverage.totals.rows!==fields.length*labels.length ||
      !fields.every(k=>labels.every(event=>coverage.answers.some(a=>
        a.field===view+"."+k && a.event===event && a.state===state && a.method!=="open")))) return;
  const [entry,more]=entries.filter(x=>x.cells.length!==1 || x.cells[0].condition);
  if (!entry || more || entry.cells.length!==2) return;
  const matched=entry.cells[0];
  if (expected.some(tag=>tag!==matched.state && value(tag)===matched.value)) return;
  const names=active.values.filter(v=>v.field.startsWith("saved.")).map(v=>leaf(v.field));
  const check=echo(entry,assignment,names);
  const shown=details({view,fields:fields.filter(k=>k!==label),table,matched,cards,assignment});
  if (!check || !shown) return;
  const phases=start.state+" shows "+quote(value(start.state))+". "+state+" shows "+quote(value(state))+
    " and ignores "+start.caller+".";
  return {phases,check,others:replies(entries.filter(x=>x!==entry)),shown};
}
