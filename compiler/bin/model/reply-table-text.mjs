// Each short line stands on its own and includes every reply of the
// operation in that state. Never clip a label or a late exception.
import { checkedTables } from "./reply-table-run.mjs";

function conditionText({left,op,right,literal}) {
  if (typeof literal==="boolean") return left+"="+(op==="==");
  const readable={"==":"=","!=":"≠","<=":"≤",">=":"≥"}[op] ?? op;
  return left+" "+readable+" "+(right ?? JSON.stringify(literal));
}

function band(c) {
  if (c.condition) return c.condition.all ?
    "if "+c.condition.all.map(conditionText).join(" and ")+" → " : "otherwise → ";
  if (!c.field) return "";
  const name=c.field==="input" ? "" : c.field.slice(6)+"=";
  const range=c.flag!==undefined ? String(c.flag) : c.lo===c.hi ? String(c.lo) : c.lo+"…"+c.hi;
  return name+range+" ";
}

function summarize({state,operation,field,entries},brief) {
  const key=[field.view,...field.to].join(".");
  const groups=new Map();
  for (const {event,cells} of entries) {
    const outcomes=cells.map(c=>band(c)+JSON.stringify(c.value)+
      (brief ? "" : " ("+c.state+(c.terminal ? ", final" : "")+")")).join(", ");
    if (!groups.has(outcomes)) groups.set(outcomes,[]);
    groups.get(outcomes).push(event.split("::")[1]);
  }
  const parts=[...groups].map(([text,tags])=>tags.join("/")+" "+text+".");
  if (!brief) return ["After "+operation+" in "+state+" read "+key+".",...parts.map(s=>"  "+s)];
  const line=state+" · "+operation+" → "+key+" · "+parts.join(" ");
  if (line.length<=126 && line.replace(/\s+/g," ")===line) return [line];
  return [];
}

export function tableLines(report,digest,brief=false) {
  const claims=checkedTables(report,digest);
  if (brief) return claims.flatMap(c=>summarize(c,true)).slice(0,2);
  const lines=claims.length ? ["Proved on committed replies and successful reads. Some inputs may be unreachable.",
    ...claims.flatMap(c=>summarize(c,false))] : [];
  if (report?.digest===digest && digest) {
    const open=report.rows.find(r=>r.reason);
    if (open) lines.push("Public replies in "+open.state+" remain open for "+open.operation+". "+open.reason+".");
  }
  return lines;
}
