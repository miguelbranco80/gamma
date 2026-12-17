import { same } from "./load.mjs";

function effect(a,b,value) {
  for (const name of Object.keys(a.views)) if (!same(a.views[name],b.views[name]))
    return value(a.views[name])+" → "+value(b.views[name]);
  if (a.done!==b.done) return a.done ? "completed → still running" : "still running → completed";
  if (a.result?.tag!==b.result?.tag) return a.result.tag+" → "+b.result.tag;
  if (!same(a.result,b.result)) return "a different result";
  const name = a.writes.find((w,i)=>!same(w,b.writes[i]))?.kind ?? b.writes[a.writes.length]?.kind;
  return "a change to queued "+name;
}

export function influenceLines(report,value,brief=false) {
  if (report?.status!=="sampled") return [];
  const lines = [];
  for (const r of report.rows) {
    const {earlier,fresh,changed,samples} = r;
    if (!changed.earlier && (!changed.fresh || brief)) continue;
    const [vary,fixed] = changed.earlier ? [earlier,fresh] : [fresh,earlier];
    const pairs = changed.earlier ? [[0,2],[1,3]] : [[0,1],[2,3]];
    const [i,j] = pairs.find(([x,y])=>!same(samples[x].output,samples[y].output));
    const label = a=>a.kind.split("::")[0]+" #"+a.attemptId;
    const role = changed.earlier ? (r.role==="retained" ? "kept" : "earlier") : "new";
    const field = vary.path.join(".") || "reply";
    const held = "#"+fixed.attemptId+" "+(fixed.path.join(".") || "reply")+"="+value(fixed.values[Number(i>0)]);
    const prefix = "SQLite · "+r.caller.kind+" · "+role+" "+label(vary)+" "+field+" ";
    lines.push(prefix+vary.values.map(x=>value(x)).join(" → ")+" with "+held+" gave "+
      effect(samples[i].output,samples[j].output,value)+".");
    if (brief) break;
    if (r.cancelled.length) lines.push("On-time replies to cancelled #"+r.cancelled.join(", #")+" changed nothing in SQLite.");
  }
  return [...new Set(lines)];
}
