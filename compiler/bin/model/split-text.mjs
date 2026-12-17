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
