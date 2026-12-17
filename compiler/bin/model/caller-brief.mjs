// When a branching start leads to a small set of caller choices, show
// the whole group. The complete, disjoint partition justifies "else".
// Do not drop a differing assignment or clip one of the conditions.
import {show} from "./decision-formula-text.mjs";
import {checkedRules} from "./event-replay.mjs";
import {testText,valueText} from "./event-rule-text.mjs";
import {same} from "./load.mjs";
import {checkedStart} from "./start-replay.mjs";

const fits=s=>s.length<=126 && s.trim().replace(/\s+/g," ")===s;
const simple=c=>!c.equations && !c.unknown.length && !c.arm && !c.options?.length && !c.tags?.length && !c.selection;
const inverse={"==":"!=","!=":"==",">":"<=","<":">=",">=":"<","<=":">"};

function test(t) {
  if (t.type==="Bool" && t.literal===true && !t.left.includes("#") && ["==","!="].includes(t.op))
    return (t.op==="=="?"":"not ")+t.left;
  return testText(t);
}

function clauses(cells,effects) {
  if (cells.length<2 || cells.length>3 || effects.some(x=>!x)) return;
  const parts=[], excluded=[];
  for (const [i,{condition:c}] of cells.entries()) {
    if (i===cells.length-1) {
      parts.push("Else "+effects[i]+".");
      break;
    }
    let when;
    if (c?.rule) when=show(["and",...c.rule]);
    else if (c?.all?.length) {
      // The falsity of a previous one-test alternative is already known
      // here. It says nothing about any individual test of a conjunction.
      when=c.all.filter(t=>!excluded.some(x=>same(x,t))).map(test).join(" and ");
      if (c.all.length===1) excluded.push({...c.all[0],op:inverse[c.all[0].op]});
    }
    if (!when) return;
    parts.push((i?"Else if ":"")+when+" → "+effects[i]+".");
  }
  return parts.join(" ");
}

function scalar(c) {
  if (!simple(c)) return;
  if (!c.values.length) return c.entered ? c.to : "stay";
  const [v,other]=c.values;
  if (other || v.field!=="saved") return;
  if (!c.entered && same(v.value,{key:"saved"})) return "stay";
  const text=valueText(v.value,v.type);
  return c.entered ? c.to+"("+text+")" : "stay and set saved = "+text;
}

// Name both destinations only when the saved and queued fields are
// paired exactly. Only a fixed timeout can be left in the full report.
function record(c) {
  if (!simple(c) || !c.entered || c.queue.kind!=="write") return;
  const saved=c.values.filter(x=>x.field.startsWith("saved."));
  const sent=c.values.filter(x=>x.field.startsWith("sent."));
  const timeout=c.values.find(x=>x.field==="timeout");
  if (!saved.length || c.values.length!==saved.length+sent.length+1 ||
      saved.length!==sent.length || !Number.isSafeInteger(timeout?.value.literal)) return;
  const root=sent[0].field.split(".")[1], copies=[], changes=[];
  for (const {field,value,type} of saved) {
    const key=field.slice(6);
    if (!/^\w+$/.test(key) || !sent.some(v=>v.field==="sent."+root+"."+key &&
        v.type===type && same(v.value,value))) return;
    if (same(value,{key:"start."+key})) copies.push(key);
    else changes.push(key+" = "+valueText(value,type));
  }
  const all=[copies.length && copies.join(", ")+" ← start",...changes].filter(Boolean);
  const action="save & queue "+c.queue.operation+"."+root+" · ";
  return {to:c.to,full:action+all.join(" · "),focus:changes.length && action+changes.join(" · ")};
}

function group(rows,key) {
  const blocks=[];
  for (const items of Map.groupBy(rows,x=>JSON.stringify([x.event,key(x)])).values()) {
    const prefix=items.map(x=>x.state).join("/")+" + "+items[0].event;
    blocks.push({prefix,...items[0]});
  }
  return blocks;
}

export function callerChoices(e,digest) {
  const start=checkedStart(e.startRules,digest)?.claim, events=e.eventRules;
  if (!start || start.boundary || start.cells.some(c=>c.requests.length) ||
      !events?.rows.length || events.truncated) return [];
  const opening=clauses(start.cells,start.cells.map(scalar));
  const rows=checkedRules(events,digest);
  if (!opening || rows.length!==events.rows.length ||
      !start.cells.some(c=>rows.some(r=>r.state===c.to))) return [];
  const rules=[],writes=[];
  for (const {complete,claim:c} of rows) {
    if (!complete || c.timer || c.boundary || c.cells.filter(x=>x.queue).length>1) return [];
    const {state,event}=c;
    const send=c.cells.find(x=>x.queue);
    if (send) {
      const payload=record(send);
      // A destination label alone must identify the sending alternative.
      if (!payload || c.cells.some(x=>x!==send && x.to===send.to)) return [];
      writes.push({state,event,payload});
    }
    const text=clauses(c.cells,c.cells.map(x=>x.queue ? x.to : scalar(x)));
    if (!text) return [];
    rules.push({state,event,text});
  }
  const lines=["Start · "+opening];
  for (const {prefix,text} of group(rules,r=>r.text)) lines.push(prefix+" · "+text);
  for (const {prefix,payload} of group(writes,w=>w.payload)) {
    const line=text=>prefix+" → "+payload.to+" · "+text+".";
    const full=line(payload.full);
    lines.push(fits(full) || !payload.focus ? full : line(payload.focus));
  }
  return lines.every(fits) ? lines : [];
}
