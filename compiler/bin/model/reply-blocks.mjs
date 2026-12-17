// A wider decision can still fit if we keep the entire reply table
// together. Each row names both the destination and its public answer.
import {checkedActions} from "./caller-action-run.mjs";
import {labeledCases} from "./decision-formula-text.mjs";
import {testText} from "./event-rule-text.mjs";
import {same} from "./load.mjs";
import {checkedTables} from "./reply-table-run.mjs";

const fits=line=>line.length<=126 && line.trim().replace(/\s+/g," ")===line;
const answer=c=>c.state+(c.terminal?" (final)":"")+" "+JSON.stringify(c.value);
const name=e=>e.event.split("::")[1];
const inverse={"==":"!=","!=":"==","<=":">",">":"<=",">=":"<","<":">="};

// When the two positive cells are P and T, P and not T, their exact
// shared fallback is not P. Do not factor arbitrary overlapping tests.
function factored(cells) {
  const [a,b,other]=cells;
  const yes=a.condition?.all, no=b.condition?.all;
  if (cells.length!==3 || !yes?.length || !no?.length || yes.length<2 ||
      !same(other.condition?.otherwise,[yes,no]) ||
      !same(yes.slice(0,-1),no.slice(0,-1))) return;
  const test=yes.at(-1);
  if (!inverse[test.op] || !same({...test,op:inverse[test.op]},no.at(-1))) return;
  const prefix=yes.slice(0,-1).map(t=>testText(t)).join(" and ");
  return [[other,"if not ("+prefix+")"],[a,"else if "+testText(test)],[b,"otherwise"]];
}

function paragraph({state,operation,field,entries}) {
  const varying=entries.filter(e=>e.cells.length>1);
  if (varying.length!==1 || entries.some(e=>e.cells.some(c=>c.text || typeof c.value!=="string"))) return;
  const [entry]=varying, fixed=entries.filter(e=>e!==entry);
  if (fixed.some(({cells:[c]})=>c.condition || c.field || c.flag!==undefined || c.lo!==undefined)) return;
  const key=[field.view,...field.to].join(".");
  const short=Array.from(Map.groupBy(fixed,e=>answer(e.cells[0])),([text,items])=>
    items.map(name).join("/")+" → "+text+".");
  const head=[state+" · "+operation+" → "+key+".",...short,"For "+name(entry)].join(" ");
  const cases=factored(entry.cells) ?? labeledCases(entry.cells);
  if (cases.some(([,label])=>!label)) return;
  const lines=[head];
  for (const [c,label] of cases) {
    const part=label[0].toUpperCase()+label.slice(1)+" → "+answer(c)+".";
    if (lines.length>1 && fits(lines.at(-1)+" "+part)) lines[lines.length-1]+=" "+part;
    else lines.push(part);
  }
  if (lines.length<=4 && lines.every(fits)) return lines;
}

// Pair the answer with an independently checked direct read. Require
// one read operation and one waiting state. A read-only protocol can
// also have a stop or a later caller decision with no requests.
export function readBlock(e,digest) {
  const actions=checkedActions(e.callerActions,digest);
  if (!actions || actions.noPriorWrites.length!==actions.live.length+actions.finals.length) return [];
  const reads=actions.rows.filter(r=>r.kind==="read");
  if (!reads.length || reads.some(r=>r.read?.status!=="proved" ||
      r.to!==reads[0].to || r.operation!==reads[0].operation)) return [];
  for (const table of checkedTables(e.replyTables,digest)) {
    if (table.state!==reads[0].to || table.operation!==reads[0].operation) continue;
    const lines=paragraph(table);
    if (lines) return lines;
  }
  return [];
}
