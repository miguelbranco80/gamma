import {join} from "node:path";
import {wire} from "./receipt-origin-model.mjs";
import {checkedAmounts} from "./terminal-amounts.mjs";

function relation(rule,x,y) {
  if (!rule) return;
  if (!rule.formula) return rule.above?x+" ≤ "+y:rule.below?x+" ≥ "+y:undefined;
  const {shift,floor}=rule.formula;
  const n=BigInt(shift);
  const expr=y+(n===0n?"":n<0n?" − "+(-n):" + "+n);
  return x+" = "+(floor===0?"max(0, "+expr+")":expr);
}

function example(sample,x,y) {
  const {sent,loss,display:[a,b]}=sample;
  const via=loss==="TimedOut"?"after timeout":"after reopening";
  return "SQLite · "+y+" was "+sent+". "+x+" was "+a+" directly and "+(a===b?"":b+" ")+via+".";
}

export function terminalAmountLines(e,out,brief=false) {
  const checks=checkedAmounts(e,out && join(out,"current"));
  const lines=[];
  let highlight=[];
  for (const {operation,tag,rows} of checks) for (const r of rows) {
    const x=wire(r.view).replaceAll(".#Some",".value"),y=operation+wire(r.sent).slice(4);
    const [all,...routes]=r.groups;
    const condition=tag+" requires one earlier "+operation+" queue. ";
    const result=relation(all.proved,x,y);
    const usable=r.samples.filter(s=>s.display.every(Number.isSafeInteger));
    const both=usable.find(s=>s.display[0]===s.display[1] && s.sent!==s.display[0]);
    if (result) lines.push("Proved · "+condition+result+".");
    for (const q of routes) {
      const specific=relation(q.proved,x,y);
      if (specific && specific!==result)
        lines.push("Proved · On "+q.event+", "+condition+specific+".");
    }
    if (rows.length!==1) continue;
    for (const s of usable) if (s.display.some(n=>n!==s.sent)) lines.push(example(s,x,y));
    // Existing receipt highlights already show differing answers. Here
    // prioritize amounts that agree on both paths and differ from the write.
    const proof=all.proved?.formula?[
      "Proved · Fresh run, successful read in "+tag+" · "+result+" (one earlier queue)."
    ]:[];
    if (both) highlight=[example(both,x,y),...proof];
    else if (!highlight.length) highlight=proof;
  }
  if (brief) return highlight;
  return lines.length?["Terminal numbers on successful reads from a fresh instance.",...lines]:[];
}
