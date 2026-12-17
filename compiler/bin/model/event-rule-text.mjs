import {labeledCases,show} from "./decision-formula-text.mjs";
import {checkedRefusals} from "./event-refusal.mjs";
import {checkedRules} from "./event-replay.mjs";
import {recordText} from "./event-record-choice.mjs";
import {equationText} from "./shared-calculation.mjs";
import {disagreementLines,splitLines} from "./split-text.mjs";
import {outcomeLines} from "./calculated-outcomes.mjs";
import {bandLine} from "./result-bands.mjs";
import {workLines} from "./event-work-text.mjs";
import {inputEffectLines} from "./input-effect.mjs";

const ops={"==":"=","!=":"≠","<=":"≤",">=":"≥"};
const label=v=>JSON.stringify(v);
export function duration(ms) {
  return ms && ms%1000===0 ? ms/1000+"s" : ms+"ms";
}
export function valueText(v,type) {
  if (v.date) return v.fields.includes(v.date) ? v.date :
    (v.date==="minimum"?"min":"max")+"("+v.fields.join(", ")+")";
  if (v.formula) return show(v.formula);
  if (v.word) return v.word[2].map(x=>typeof x==="string"?label(x):x[1]).join(" + ");
  if (v.flag) {
    const branch=x=>x.flag ? "("+valueText(x,type)+")" : valueText(x,type);
    return branch(v.yes)+" if "+v.flag+", else "+branch(v.no);
  }
  if (v.key) return v.key.replace(".#Some",".value").replace(/\.#as_\w+/,".value")+(v.delta ? (v.delta<0?" − ":" + ")+
    (type==="Instant" ? duration(Math.abs(v.delta)) : Math.abs(v.delta)) : "");
  return type==="Duration" ? duration(v.literal) : label(v.literal);
}
export function testText(a,short=false) {
  const field=x=>short?x.replace(/^input\./,""):x;
  const left=field(a.left), right=a.right ? field(a.right) : label(a.literal);
  if (!a.right && typeof a.literal==="boolean" && ["==","!="].includes(a.op)) {
    const yes=(a.op==="==")===a.literal;
    if (left.endsWith(".#isSome")) return left.slice(0,-8)+(yes ? " is present" : " is absent");
    if (left.includes(".#is_")) return left.replace(".#is_",yes ? " is " : " is not ");
  }
  return left+" "+(ops[a.op]??a.op)+" "+right;
}

function assignment({field,type,value}) {
  const name=field==="safeUntil" ? "safe_until" : field.replace(/^saved(?=\.|$)/,"next");
  return name+" = "+valueText(value,type);
}

function describe(c) {
  const state=(c.entered ? c.terminal?"finish in ":"enter " : "stay in ")+c.to;
  const work=c.queue ? "Queue one "+c.queue.operation+" ("+c.queue.kind+")." : "Queue no new request.";
  const effects=[state+". "+work];
  if (c.arm) effects.push("Arm "+c.arm.event+" in "+duration(c.arm.delayMs)+".");
  return [...effects,...assignmentLines(c)];
}

// Describe only the named leaves, never the whole record. An arithmetic
// edit, rename, or a switch to a different source ends the run of copies.
function copies(values) {
  const result=[];
  for (let i=0;i<values.length;) {
    const x=values[i], dot=x.field.lastIndexOf("."), dest=x.field.slice(0,dot);
    const source=x.value.key?.slice(0,x.value.key.lastIndexOf("."));
    const names=[];
    if (dest.includes(".") && dot>=0 && source && !dest.includes("#") && !source.includes("#as_")) {
      for (let j=i;j<values.length;j++) {
        const {field,value}=values[j];
        const name=field.slice(dot+1);
        if (!field.startsWith(dest+".") || !/^\w+$/.test(name) ||
            Object.keys(value).length!==1 || value.key!==source+"."+name) break;
        names.push(name);
      }
    }
    if (names.length<4) {
      result.push(assignment(x));
      i++;
    } else {
      result.push(dest.replace(/^saved\./,"next.")+" copies "+names.join(", ")+" from "+valueText({key:source}));
      i+=names.length;
    }
  }
  return result;
}

// A record can supply both the next payload and a request argument.
// Group exact, same-name copies only. Keep every leaf name visible and
// fall back to individual equations on any difference between the two.
function pairedCopies(c) {
  if (!c.queue || c.unknown?.length || c.options?.length || c.tags?.length || c.selection) return;
  const saved=c.values.filter(v=>v.field.startsWith("saved."));
  const sent=c.values.filter(v=>v.field.startsWith("sent."));
  if (saved.length<4 || saved.length!==sent.length) return;
  const target=sent[0].field.match(/^(sent\.\w+)\.\w+$/)?.[1];
  const from=saved[0].value.key?.match(/^((?:saved|start|input)(?:\.\w+)*)\.\w+$/)?.[1];
  if (!target || !from) return;
  const names=saved.map(v=>v.field.slice(6));
  for (const [i,name] of names.entries()) {
    if (!/^\w+$/.test(name) || sent[i].field!==target+"."+name || sent[i].type!==saved[i].type ||
        [saved[i],sent[i]].some(v=>Object.keys(v.value).length!==1 || v.value.key!==from+"."+name)) return;
  }
  const rest=c.values.filter(v=>!saved.includes(v) && !sent.includes(v));
  return ["next and "+target+" copy "+names.join(", ")+" from "+from,...rest.map(assignment)];
}

export function assignmentText(c,compact=false) {
  const record=c.calculation?.record;
  if (record) return [recordText(record),...copies(c.values.filter(v=>!v.field.startsWith(record.field+".")))];
  const shown=pairedCopies(c)??(compact || c.arm ? copies(c.values) : c.values.map(assignment));
  if (c.equations) shown.push(...equationText(c.equations));
  for (const {field,tag,from,values,carry} of c.tags ?? []) {
    if (carry) { shown.push(field.replace(/^saved/,"next")+" = "+field); continue; }
    const body=!values ? from : values[0].suffix ?
      "{ "+values.map(v=>v.suffix.slice(1)+" = "+valueText(v.value,v.type)).join(", ")+" }" :
      valueText(values[0].value,values[0].type);
    shown.push(field.replace(/^saved/,"next")+" = "+tag+(body?"("+body+")":""));
  }
  if (c.selection) shown.push("next and "+c.selection.outputs[1]+" match the same present value from "+
    c.selection.inputs.join(" or "));
  for (const {field,kind,from,values} of c.options ?? []) {
    const target=field.replace(/^saved(?=\.|$)/,"next");
    if (kind==="build") {
      const body=values.map(v=>(v.suffix?v.suffix.slice(1)+" = ":"")+valueText(v.value,v.type)).join(", ");
      shown.push(target+" = Some("+(values[0].suffix?"{ "+body+" }":body)+")");
      continue;
    }
    shown.push(target+" = "+(kind==="none" ? "None" : kind==="copy" ? from : "Some("+from+")"));
  }
  return shown;
}

export function assignmentLines(c,compact=false) {
  const effects=[],shown=assignmentText(c,compact);
  // Keep an assignment intact, including spaces inside a literal.
  // Put the outgoing fields on their own line after the state.
  let row="";
  for (const x of shown) {
    if (row && (row.length+x.length>108 || row.startsWith("next") && x.startsWith("sent."))) {
      effects.push(row+".");
      row="";
    }
    row+=(row ? " · " : "")+x;
  }
  if (row) effects.push(row+".");
  if (c.unknown.length) effects.push("Unresolved values · "+c.unknown.join(", ")+".");
  return effects;
}

export function transferLines(claim,examples,replays=[]) {
  if (!claim.deferredFrom) return [];
  const trials=[...examples,...replays].filter(e=>e.transfer);
  // Prefer a witness that shows what the alarm observed after another replay.
  const sample=trials.find(e=>e.decision>1)??trials[0], x=sample?.transfer;
  if (!x) return ["    No deferred firing confirmed on this handler."];
  const lines=["    SQLite example · "+x.state+" armed timer #"+x.timerId+" at "+x.armedAtMs+" ms. Due at "+
    x.dueAtMs+" ms, fired at "+x.firedAtMs+" ms and replayed at "+x.replayedAtMs+" ms."];
  const steps=sample.batch.order.map(({input,next})=>input.kind+(input.timerId==null?"":" #"+input.timerId)+
    " → "+next.tag+(Number.isSafeInteger(next.value)?"("+next.value+")":""));
  lines.push("    In one commit · "+steps.join(", then ")+".");
  return lines;
}

export function eventRuleLines(report,digest) {
  const rows=checkedRules(report,digest,{direct:true});
  const refusals=refusalLines(report,digest);
  if (!rows.length) return refusals;
  const lines=["Proved for committed decisions · input is this event, saved is the state before it, next is the state after it.",
    rows.some(r=>r.claim.cells.some(c=>c.queue)) ?
      "  A queued request can expire or be cancelled before the adapter starts. Some branches may be unreachable." :
      "  Some branches may be unreachable."];
  if (rows.some(r=>r.claim.boundary?.deferred.length))
    lines.push("  Later FIFO replays in the same transaction can change next and retire its requests or timers before commit.");
  if (rows.some(r=>r.claim.boundary?.guarded))
    lines.push("  Executable guards can reject the whole transaction.");
  if (rows.some(r=>r.claim.boundary?.emits))
    lines.push("  Host emissions are checked on examples only.");
  for (const row of rows) {
    const {claim:c,examples,targets,replays}=row;
    lines.push("  "+c.state+" · "+(c.outside?"deferred alarm ":c.timer?"alarm ":"")+c.event+" L"+c.line+
      ". SQLite examples for "+examples.length+" of "+targets+" cases."+(replays ? " Plus "+replays.length+(replays.length===1?" FIFO trial.":" FIFO trials.") : ""));
    lines.push(...transferLines(c,examples,replays));
    for (const [cell,formula] of labeledCases(c.cells)) {
      const when=formula ? formula[0].toUpperCase()+formula.slice(1) : cell.condition ? cell.condition.all ?
        "If "+cell.condition.all.map(a=>testText(a)).join(" and ") : "Otherwise" : "Always";
      const [first,...more]=describe(cell);
      const separator=when.split("\n").at(-1).length+first.length>112 ? "\n      → " : " → ";
      lines.push("    "+when+separator+first,...more.map(s=>"      "+s));
      if (cell.split) lines.push("      Proved over all integer pairs within these limits.",
        ...splitLines(cell.split).map(x=>"        "+x));
      if (cell.bands) lines.push("      "+bandLine(cell)+".");
      lines.push(...workLines(c,cell,examples).map(x=>"      "+x));
      lines.push(...outcomeLines(cell,examples));
      lines.push(...disagreementLines(cell,examples).map(x=>"      "+x));
    }
    lines.push(...inputEffectLines(row,digest).map(x=>"    "+x));
    if (c.taskStop) {
      const work=examples[0].retired.map(r=>r.kind);
      lines.push("    SQLite example · no call to "+c.taskStop+" on this ticket.");
      if (work.length) lines.push("    Retired "+work.join(", ")+" in storage. A remote service may still act.");
    }
    const moved=replays?.find(e=>e.movedFrom!==undefined);
    if (moved) {
      const direct=examples[moved.movedFrom], a=direct.batch.order[direct.decision], b=moved.batch.order[moved.decision];
      const label=(step,i)=>step.atMs+" ms → "+step.next.tag+(a.next.tag===b.next.tag?" (exit "+(i+1)+")":"");
      lines.push("    SQLite · same "+c.event+" payload and prior state. Direct at "+label(a,direct.index)+
        ". FIFO replay at "+label(b,moved.index)+".");
    }
    const changed=replays?.find(e=>e.batch.order[e.decision].next.tag!==e.state.tag);
    if (changed) {
      const {batch,decision,state}=changed;
      const steps=batch.order.slice(decision).filter(d=>!d.deferred).map(d=>d.input.kind+" → "+d.next.tag);
      lines.push("    SQLite example · "+steps.join(", then ")+". Committed state · "+state.tag+".");
    }
  }
  return [...lines,...refusals];
}

function conflictLine(row,conflict,brief) {
  if (conflict.sites) {
    const where=row.state+" + "+row.event+" · ";
    const names=conflict.sites.map(s=>s.operation+" L"+s.line).join(", ");
    if (conflict.activation) {
      const {index,line,inactive}=conflict.activation;
      const scope=where+"exit "+(index+1)+" L"+line+" · ";
      const body=scope+"Only "+names+" active. The guards cannot all pass.";
      if (brief) return body.length<=126 ? body :
        "One request combination at handler L"+row.line+", exit "+(index+1)+" cannot pass. See the full report.";
      const skipped=inactive.map(s=>s.operation+" L"+s.line).join(", ");
      return body+(skipped?" Inactive · "+skipped+".":"")+" Other combinations or exits may pass.";
    }
    const full=where+names+" cannot pass their guards together.";
    if (!brief && conflict.conditional)
      return full+" This applies when all listed requests are active. A smaller group may pass.";
    if (!brief || full.length<=126) return full;
    return "The requests at handler L"+row.line+" cannot pass together. See the full report.";
  }
  const {index,line,condition,operation}=conflict;
  const all=xs=>xs.map(t=>testText(t)).join(" and ");
  const when=!condition ? "" : condition.all ? all(condition.all) :
    condition.rule ? labeledCases([{condition}])[0][1].replace(/^if /,"") :
    "not ("+condition.otherwise.map(xs=>"("+all(xs)+")").join(" or ")+")";
  const head=row.state+" + "+row.event;
  const source=condition ? "branch" : "handler";
  const rule="No typed "+operation+" request from this "+source+" can pass its guards.";
  const full=head+(when ? " when "+when : "")+" · send L"+line+" · "+rule;
  if (!brief || full.length<=126 && full.replace(/\s+/g," ")===full) return full;
  const short=head+" · exit "+(index+1)+", send L"+line+" · "+rule;
  return short.length<=126 ? short : "A proved guard conflict at send L"+line+" needs review. See the full report.";
}

export function refusalLines(report,digest,brief=false) {
  const lines=[];
  for (const r of checkedRefusals(report,digest)) {
    const {rule,inputs,conflict}=r.refusal;
    if (brief && conflict) lines.push(conflictLine(r,conflict,true));
    const {atMs,event}=inputs.at(-1);
    const where=rule.name+" L"+rule.line+" blocked "+rule.operation;
    const body=event.payload===undefined ? "" : " "+JSON.stringify(event.payload);
    if (brief) {
      const summary=x=>"One SQLite trial · "+r.state+" + "+r.event+x+" · "+where+". Rolled back.";
      const full=summary(body);
      lines.push(full.length<=126 && full.replace(/\s+/g," ")===full ? full : summary(""));
    } else {
      lines.push("Open · "+r.state+" · "+r.event+" L"+r.line+". In one SQLite trial, "+where+
        ". State, input IDs, queues and timers were unchanged.");
      lines.push("  Last input at "+atMs+" ms · "+r.event+body+".");
      if (conflict) lines.push("  "+conflictLine(r,conflict,false));
    }
  }
  return lines;
}
