// A permanent None is already certified by source induction. Surface
// that exact invariant, and link examples of other slots being filled.
// A missing example or an unused spelling cannot establish this fact.
import { observed } from "./invariant-samples.mjs";

const name = field=>field==="saved" ? "the saved value" : field.slice("saved.".length);
const present = (state,key)=>observed({saved:state?.value},key)===true;

export function emptySlots(facts,windows,choices) {
  if (facts?.status!=="proved" || !facts.digest || !facts.proof?.digest) return;
  const sameWindows = windows?.status==="analyzed" && windows.program?.digest===facts.digest;
  const sameChoices = choices?.status==="analyzed" && choices.digest===facts.digest;
  const rows = [];
  for (const state of facts.states) {
    if (state.excluded) continue;
    for (const [index,f] of state.facts.entries()) {
      // Only tags outside other constructors have unconditional meaning.
      if (!/^saved(?:\.\w+)*\.#isSome$/.test(f.a) || f.op!=="==" || f.b!==false || f.plus || f.shift) continue;
      const field = f.a.slice(0,-".#isSome".length);
      const row = {state:state.tag,field,fact:index,choices:[],fills:[]};
      const contradiction = source=>({status:"disagreement",state:state.tag,field,source,digest:facts.digest});
      for (const r of sameChoices ? choices.rows : []) {
        if (r.state!==state.tag) continue;
        if (r.examples.some(x=>x.runs.some(run=>present(run.before,f.a)))) return contradiction("choice");
        const slots = r.slots.map(k=>"saved."+k);
        if (slots.includes(field)) row.choices.push({event:r.event,line:r.line,other:slots.find(k=>k!==field)});
      }
      for (const [i,r] of (sameWindows ? windows.rows : []).entries()) {
        if (r.status!=="witnessed" || r.state!==state.tag || r.sample?.start?.state?.tag!==state.tag) continue;
        if (present(r.sample.start.state,f.a)) return contradiction("reply window");
        if (r.kind!=="option") continue;
        const point = r.sample.points.findIndex(p=>p.outcome==="filled" && p.replyFirst.reply==="settled");
        if (point<0) continue;
        if (r.field===field) return contradiction("reply window");
        if (row.choices.some(c=>c.other===r.field) && !row.fills.some(x=>x.event===r.event && x.field===r.field))
          row.fills.push({event:r.event,field:r.field,line:r.line,window:i,point});
      }
      rows.push(row);
    }
  }
  if (!rows.length) return;
  rows.sort((a,b)=>b.fills.length-a.fills.length || b.choices.length-a.choices.length);
  return {status:"analyzed",digest:facts.digest,induction:facts.proof.digest,rows,
    scope:"After successful steps from a fresh start, whenever the indicated state is reached. No upgrade. Other slot fills are individual SQLite examples."};
}

function message(row) {
  const lines = ["From a fresh start, "+name(row.field)+" is always empty in "+row.state+"."];
  const choice = row.choices[0];
  if (choice) lines.push(choice.event+" cannot see both "+name(choice.other)+" and "+name(row.field)+" present.");
  const events = row.fills.filter(x=>x.field===choice?.other).slice(0,2).map(x=>x.event);
  if (events.length===2) lines.push("In separate SQLite runs, "+events.join(" and ")+" each filled "+name(choice.other)+".");
  return lines;
}

export function emptyShort(report) {
  if (report?.status==="disagreement") return ["A "+report.source+" example contradicts the empty slot proof for "+
    name(report.field)+" in "+report.state+"."];
  if (report?.status!=="analyzed") return [];
  const [fact,why,example] = message(report.rows[0]);
  return [[fact,why].filter(Boolean).join(" "),example].filter(Boolean);
}

export function emptyFull(report) {
  if (report?.status!=="analyzed") return emptyShort(report);
  return report.rows.slice(0,4).flatMap(row=>message(row).map((s,i)=>i ? "  "+s : s));
}
