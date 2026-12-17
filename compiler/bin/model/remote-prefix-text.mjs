import {append} from "./decision-rows.mjs";
import {valueText} from "./event-rule-text.mjs";

const op={"==":"=","!=":"≠","<=":"≤",">=":"≥"};
const next=field=>field.replace(/^saved(?=\.|$)/,"next");
const read=(v,event)=>v.value.key?.replace(/^input(?=\.|$)/,event)??valueText(v.value,v.type);

export function prefixLines({claim,commit,fifoExclusions},{compact=false}={}) {
  const {base,update,select}=commit.prefix, [c]=claim.cells;
  const lines=[],pad="          ";
  const initial=field=>read(base.find(v=>v.field===field),"reply");
  const reference=(key,prior=false)=>{
    if (!/^saved(?:\.|$)/.test(key)) return key.replace(/^input(?=\.|$)/,select.event);
    const last=update?.values.find(v=>v.field===key);
    if (!last) return initial(key);
    const value=read(last,update.event);
    const place=prior?" before this "+select.event:"";
    const after=last.value.key?.split(".")[0]==="input"?"last "+value+place:
      value+" if any "+update.event+place;
    return after+" (otherwise "+initial(key)+")";
  };
  const excluded=select && fifoExclusions?.destinations.includes(select.to);
  if (select && !excluded) {
    const condition=select.tests.map(t=>reference(t.left,true)+" "+(op[t.op]??t.op)+" "+
      (t.right?reference(t.right,true):JSON.stringify(t.literal))).join(" and ");
    const lead="First "+select.event+(condition?" where "+condition:"");
    lines.push("        "+lead+" → commit "+select.to+" · "+select.queue.operation+" pending");
    // Keep both field names visible even when their values coincide.
    const groups=new Map();
    for (const v of select.values) {
      const expr=v.value.key?reference(v.value.key,true):valueText(v.value,v.type);
      if (!groups.has(expr)) groups.set(expr,[]);
      groups.get(expr).push(next(v.field));
    }
    const equations=[];
    for (const [expr,names] of groups) append(equations,[...names,expr].join(" = "),pad);
    lines.push(...equations);
    const {retain}=commit.graph[0].routes.find(r=>r.entered);
    const rest=claim.fifo.possible.filter(x=>!retain.includes(x));
    if (compact) {
      if (retain.length) lines.push(pad+"Later "+retain.join(" and ")+" inputs stay buffered.");
      if (rest.length) lines.push(pad+"Later "+rest.join(" and ")+" inputs are ignored.");
    }
  }
  const empty=select && !excluded?"No match":"At commit";
  if (compact) lines.push("        "+empty+" → "+c.to+" · all inputs consumed · no new requests");
  if (update?.values.length) {
    if (!compact) lines.push("        "+empty+" in "+c.to);
    for (const v of update.values) lines.push(pad+next(v.field)+" = "+reference(v.field));
  }
  return lines;
}
