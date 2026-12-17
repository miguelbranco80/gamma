// A short rule always includes both exits and the condition separating
// them. If a clause would need clipping, keep it in the full report.
import {checkedRules} from "./event-replay.mjs";
import {duration,testText,valueText} from "./event-rule-text.mjs";
import {issueOriginLines} from "./issue-origins-text.mjs";
import {same} from "./load.mjs";

const fits=s=>s.length<=126 && s.trim().replace(/\s+/g," ")===s;
const unchanged=({field,value})=>field===value.key && !value.delta && !value.flag;
const simple=cell=>!cell.equations && !cell.unknown.length && !cell.options?.length && !cell.tags?.length && !cell.selection;
const next=cell=>cell.entered ? cell.to : "stay";

function details(pos,event) {
  const saved=[],copies=[],sent=[];
  let cutoff;
  for (const {field,value:v,type} of pos.values) {
    const text=valueText(v,type);
    if (field==="safeUntil") cutoff=text;
    else if (field==="timeout" && v.literal!==undefined) continue;
    else if (field.startsWith("saved.") || field==="saved") {
      const name=field==="saved" ? "value" : field.slice(6);
      if (text==="input."+name) copies.push(name);
      else saved.push(name+" = "+text);
    } else {
      const name=field.replace(/^sent\./,"");
      // The full report includes fixed timeouts and direct same-name
      // copies of launch fields. Keep changed origins and all literals.
      if (text!=="start."+name.split(".").at(-1)) sent.push(name+" = "+text);
    }
  }
  if (copies.length) saved.unshift(copies.join(", ")+" from "+event);
  const lines=[];
  if (saved.length) lines.push("On match, save "+saved.join(", ")+".");
  if (pos.queue) {
    const data=sent.length ? " · "+sent.join(", ") : "";
    lines.push("On match, queue "+pos.queue.operation+data+"."+(cutoff ? " Cutoff "+cutoff+"." : ""));
  }
  return lines;
}

function group(row) {
  const {state,event,cells,timer}=row.claim;
  const [a,b]=cells;
  // A branch can be followed by a replay before commit. These short
  // labels have no room for a second state or a guard refusal.
  if (row.claim.boundary || !row.complete || cells.length!==2 || !simple(a) || !simple(b) ||
      !a.condition?.all?.length || !same(b.condition?.otherwise,[a.condition.all]) ||
      !a.entered || (!a.queue && !a.arm) || b.queue || b.arm ||
      (b.entered ? b.values.length!==0 : b.to!==state || !b.values.every(unchanged))) return;
  const ambiguous=k=>/^input\.(now|start|saved|input)(\.|$)/.test(k);
  const tests=a.condition.all.map(t=>testText(t,![t.left,t.right].some(ambiguous)));
  const then=next(a)+(a.arm ? ", arm "+a.arm.event+" in "+duration(a.arm.delayMs) : "");
  const head=state+" + "+(timer ? "alarm " : "")+event+" · "+tests.join(" and ")+
    " → "+then+". Else "+next(b)+".";
  const lines=[head,...details(a,event)];
  if (lines.every(fits)) return {lines,state,event,to:a.to,operation:a.queue?.operation};
}

// A successful release can consist solely of changing the state tag.
// Show exactly what is copied on both sides, including a re-entry into
// the same state. A replay, an alarm or a changed field needs more room.
function retained(row) {
  const {state,event,cells,timer,boundary}=row.claim;
  const [a,b]=cells;
  if (!row.complete || timer || boundary || cells.length!==2 || !a.condition?.all?.length ||
      !same(b.condition?.otherwise,[a.condition.all]) || !a.values.length ||
      cells.some(c=>!simple(c) || c.arm || c.queue || (!c.entered && c.to!==state) ||
        c.values.some(v=>!unchanged(v) || !/^saved(?:\.\w+)*$/.test(v.field)))) return;
  const fields=c=>c.values.map(v=>v.field).sort();
  if (!same(fields(a),fields(b))) return;
  const tests=a.condition.all.map(t=>testText(t));
  const outcome=c=>!c.entered ? "stay" : (c.terminal ? "finish in " : "enter ")+c.to;
  const names=fields(a).map(k=>k==="saved"?"the payload":k.slice(6));
  const copies=new Intl.ListFormat("en").format(names);
  const line=state+" + "+event+" · "+tests.join(" and ")+" → "+outcome(a)+". Else "+outcome(b)+". Keep "+copies+" in storage.";
  if (fits(line)) return {lines:[line],state,event,to:a.to};
}

// Keep witnessed problems, ordering differences and complete reply tables
// ahead of rules. Move a second explanation of the same clocks down only
// when every relevant event and its opening are shown in full.
export function addEventRules(e,digest,lines,limit) {
  const rows=checkedRules(e.eventRules,digest);
  const groups=[...rows.map(group),...rows.map(retained)].filter(Boolean);
  if (!groups.length) return [];
  const all=groups.flatMap(g=>g.lines);
  const origins=issueOriginLines(e.currentCutoffs,true);
  const later=new Set();
  for (const o of origins) {
    const rows=e.currentCutoffs.origins.rows.filter(r=>r.state===o.state && r.operation===o.operation);
    const shows=r=>groups.some(g=>g.state===r.state && g.event===r.event && g.operation===r.operation);
    const opens=s=>s.from && groups.some(g=>g.state===s.from && g.event===s.event && g.to===o.state);
    if (rows.every(r=>shows(r) && [r.bound,r.cutoff].every(f=>!f || f.anchor==="queue" || f.sources?.every(opens)))) {
      later.add(o.line);
      o.bounds.forEach(x=>later.add(x));
    }
  }
  const keep=lines.filter(s=>!later.has(s));
  const selected=[];
  if (keep.length+all.length<=limit) {
    const deferred=lines.filter(s=>later.has(s));
    lines.splice(0,lines.length,...keep,...all,...deferred);
    return all;
  }
  for (const g of groups) if (lines.length+g.lines.length<=limit) {
    lines.push(...g.lines);
    selected.push(...g.lines);
  }
  return selected;
}
