import {labeledCases} from "./decision-formula-text.mjs";
import {checkedRules} from "./event-replay.mjs";

const ops={"==":"=","!=":"≠","<=":"≤",">=":"≥"};
const label=v=>JSON.stringify(v);
export function duration(ms) {
  return ms && ms%1000===0 ? ms/1000+"s" : ms+"ms";
}
export function valueText(v,type) {
  if (v.flag) {
    const branch=x=>x.flag ? "("+valueText(x,type)+")" : valueText(x,type);
    return branch(v.yes)+" if "+v.flag+", else "+branch(v.no);
  }
  if (v.key) return v.key.replace(".#Some",".value")+(v.delta ? (v.delta<0?" − ":" + ")+
    (type==="Instant" ? duration(Math.abs(v.delta)) : Math.abs(v.delta)) : "");
  return type==="Duration" ? duration(v.literal) : label(v.literal);
}
export function testText(a,short=false) {
  const field=x=>short?x.replace(/^input\./,""):x;
  const left=field(a.left), right=a.right ? field(a.right) : label(a.literal);
  if (!a.right && left.endsWith(".#isSome")) return left.slice(0,-8)+(a.op==="==" ? " is present" : " is absent");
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
  const shown=c.values.map(assignment);
  if (c.selection) shown.push("next and "+c.selection.outputs[1]+" match the same present value from "+
    c.selection.inputs.join(" or "));
  for (const {field,kind,from} of c.options ?? []) {
    const target=field.replace(/^saved(?=\.|$)/,"next");
    shown.push(target+" = "+(kind==="none" ? "None" : kind==="copy" ? from : "Some("+from+")"));
  }
  if (shown.length) effects.push(shown.join(" · ")+".");
  if (c.unknown.length) effects.push("Unresolved values · "+c.unknown.join(", ")+".");
  return effects;
}

export function eventRuleLines(report,digest) {
  const rows=checkedRules(report,digest);
  if (!rows.length) return [];
  const lines=["Proved for committed decisions · input is this event, saved is the state before it, next is the state after it.",
    "  A queued request can expire or be cancelled before the adapter starts. Some branches may be unreachable."];
  for (const {claim:c,examples,targets} of rows) {
    lines.push("  "+c.state+" · "+(c.timer?"alarm ":"")+c.event+" L"+c.line+
      ". SQLite examples for "+examples.length+" of "+targets+" cases.");
    for (const [cell,formula] of labeledCases(c.cells)) {
      const when=formula ? formula[0].toUpperCase()+formula.slice(1) : cell.condition ? cell.condition.all ?
        "If "+cell.condition.all.map(a=>testText(a)).join(" and ") : "Otherwise" : "Always";
      const [first,...more]=describe(cell);
      lines.push("    "+when+" → "+first,...more.map(s=>"      "+s));
    }
  }
  return lines;
}
