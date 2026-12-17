import {show} from "./decision-formula-text.mjs";
const output=k=>k.replace(/^saved/,"next");

// This describes the proved optimum under the displayed constraints.
// A missing limit in the code might matter to the owner.
export function splitLines({parts,target,capacity,order,remainder}) {
  const [a,b]=parts.map(p=>output(p.field));
  const lines=parts.map(p=>"0 ≤ "+output(p.field)+" ≤ "+show(p.limit));
  if (capacity!==undefined) lines.push(a+" + "+b+" ≤ "+show(capacity));
  else lines.push("No separate total cap in this comparison.");
  lines.push("Bring the total as close as possible to "+show(target)+".");
  const winner=order.endsWith("first")?a:b;
  lines.push(order.startsWith("balanced")?
    "Then minimize the difference between the two amounts. Break ties in favor of larger "+winner+"." :
    "Among equally close totals, maximize "+winner+".");
  if (remainder) lines.push(output(remainder.field)+" = "+
    (remainder.sign===1?"target − total":"total − target")+".");
  return lines;
}

export function disagreementLines(c,examples) {
  const e=examples.find(x=>x.index===c.index && x.comparison);
  if (!e) return [];
  const v=e.comparison;
  const label=e.target.outcome ? " ("+JSON.stringify(e.target.outcome.value)+")" : "";
  const prefix="SQLite example"+label+" · ";
  if (v.violation==="difference") {
    const [x,y]=v.amounts,calc=v.sign===1?v.goal+" − "+x+" − "+y:x+" + "+y+" − ("+v.goal+")";
    return [prefix+output(v.field)+" = "+v.actual+".",
      "Compare with "+(v.sign===1?"target − total":"total − target")+" = "+calc+" = "+v.expected+".",
      "Here target is "+show(v.target)+" and total is "+v.fields.map(output).join(" + ")+"."];
  }
  const bound=typeof v.limit==="number" ? v.bound : show(v.limit)+" = "+v.bound;
  return [prefix+v.fields.map(output).join(" + ")+" = "+v.actual+", "+v.kind+" "+bound+"."];
}
