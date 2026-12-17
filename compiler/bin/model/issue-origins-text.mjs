import { hash } from "./load.mjs";

const span = n => n%1000 ? n+"ms" : n/1000+"s";

function clock(proof,state,fact) {
  if (!fact) return;
  const i = proof.offsets.indexOf(fact.offsetMs);
  if (i<0 || proof.expected[fact.check]!=="sat" || proof.expected[fact.check+1+i]!=="unsat") return;
  if (fact.anchor==="queue") return "queueing";
  if (fact.anchor!=="opening" || fact.sources?.length!==1) return;
  const [{from,event}] = fact.sources;
  return from ? event+" ("+from+" → "+state+")" : "init";
}

export function issueOriginLines(report,brief=false) {
  const o = report?.origins;
  if (report?.status!=="analyzed" || o?.status!=="analyzed" || !o.proof?.digest ||
      !o.digest || o.digest!==report.program?.digest || !Array.isArray(o.rows) ||
      !Array.isArray(o.proof.offsets) || !Array.isArray(o.proof.expected) ||
      o.proof.labels!==hash(JSON.stringify([o.digest,o.proof.digest,o.rows]))) return [];
  const lines = [];
  for (const rows of Map.groupBy(o.rows,r=>JSON.stringify([r.state,r.operation])).values()) {
    const [{operation,state}] = rows;
    const origins = rows.map(r=>clock(o.proof,state,r.cutoff));
    if (rows.length<2 || !origins.every(Boolean)) continue;
    const shared = new Set(origins).size===1;
    const times = rows.map((r,i)=>span(r.cutoff.offsetMs)+" on "+r.event+(shared ? "" : " from "+origins[i]));
    const line = "Fresh runs · "+operation+" cutoff if queued in "+state+" · "+times.join(", ")+
      (shared ? (rows.length===2 ? ", both from " : ", all from ")+origins[0] : "")+".";
    if (brief && line.length>126) continue;
    const bounds = [], before = [];
    for (const r of rows) {
      const {bound:b,cutoff:c} = r, base = clock(o.proof,state,b);
      if (c.anchor==="queue" ? c.offsetMs>0 : base && (b.offsetMs<c.offsetMs ||
          (b.offsetMs===c.offsetMs && b.comparison==="<"))) before.push(r.event);
      if (!base || (c.anchor==="opening" && b.offsetMs===c.offsetMs && b.comparison==="<")) continue;
      const text = "Fresh runs · "+r.event+" in "+state+" can queue "+operation+" only "+
        (b.comparison==="<" ? "before " : "at or before ")+base+" + "+span(b.offsetMs)+".";
      if (!brief || (!bounds.length && text.length<=126)) bounds.push(text);
    }
    lines.push({operation,state,line,bounds,before});
    if (brief) break;
  }
  return lines;
}
