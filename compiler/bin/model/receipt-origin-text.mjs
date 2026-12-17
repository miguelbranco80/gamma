import {checkedReceiptOrigins} from "./receipt-origin.mjs";
import {earlier} from "./receipt-origin-runs.mjs";

export const resultName=s=>s.to+(s.field?" with "+s.field.replace(/^saved/,"next")+" = "+JSON.stringify(s.literal):"");

function fields(pairs) {
  const names=[];
  const root=k=>k.slice(0,k.lastIndexOf("."));
  for (const [parents,group] of Map.groupBy(pairs,p=>
    p.input.includes(".") && p.input.split(".").at(-1)===p.sent.split(".").at(-1)?
      root(p.input)+" = "+root(p.sent):"")) {
    if (parents && group.length>1)
      names.push(parents+" on {"+group.map(x=>x.input.split(".").at(-1)).join(", ")+"}");
    else for (const pair of group) names.push(pair.input+" = "+pair.sent);
  }
  return names.join(", ");
}

export function receiptOriginLines(e,digest,{changesOnly=false}={}) {
  const lines=[];
  for (const {claim:c,observations,trials} of checkedReceiptOrigins(e,digest)) {
    const result=resultName(c.selector), all=c.routes.every(r=>r.one);
    const eventFor=({event,state})=>c.routes.some(x=>x.event===event && x.state!==state)?
      state+" + "+event:event;
    if (changesOnly) {
      for (const [i,changes] of observations.entries()) {
        const x=changes[0];
        if (!x) continue;
        const path=x.sent.replace(/^sent/,c.operation);
        const outcome=c.selector.field?c.selector.field.replace(/^saved/,"next")+" = "+JSON.stringify(c.selector.literal):result;
        const position=c.routes[i].one?"":"#"+x.attemptId+" ";
        lines.push("SQLite · "+position+path+" = "+JSON.stringify(x.queued)+" → "+eventFor(c.routes[i])+
          " with "+x.input+" = "+JSON.stringify(x.received)+" → "+outcome+".");
      }
      continue;
    }
    const names=c.routes.map(r=>r.state+" + "+r.event);
    const source=names.join(" or ");
    const queue="Exactly one "+c.operation+" was queued beforehand";
    if (c.only) lines.push("Proved · From a fresh start, "+result+" requires "+source+"."+
      (all?" "+queue+".":""));
    else lines.push("Open · Other ways to enter "+result+" have not been excluded.");
    const missing=r=>r.pairs.filter(x=>!x.equal &&
      !observations[c.routes.indexOf(r)].some(y=>x.sent===y.sent && x.input===y.input));
    const groups=Map.groupBy(c.routes,r=>JSON.stringify([r.prior,r.one,r.pairs,missing(r)]));
    for (const group of groups.values()) {
      const route=group[0];
      const name=c.only && groups.size===1?"At that entry":"From a fresh start, on entry to "+result+
        " via "+group.map(r=>r.state+" + "+r.event).join(" or ");
      if (!route.prior) {
        lines.push("Open · "+name+" · Cannot establish an earlier "+c.operation+" request.");
        continue;
      }
      const same=fields(route.pairs.filter(x=>x.equal));
      const open=missing(route);
      const count=route.one ? (!c.only || !all ? queue : "") : "At least one "+c.operation+" was queued beforehand";
      const facts=[count,same && !route.one?"For every earlier "+c.operation+" request, "+same:same]
        .filter(Boolean).join(" · ");
      if (facts) lines.push("Proved · "+name+" · "+facts+".");
      if (!route.one) for (const r of group) {
        const count=Math.max(...trials[c.routes.indexOf(r)].map(t=>earlier(c,t).length));
        const entry=eventFor(r)+" led to "+result;
        if (count>1) lines.push("SQLite · "+count+" "+c.operation+" requests were queued before "+entry+".");
        else lines.push("Open · Cannot establish exactly one "+c.operation+" request through "+eventFor(r)+".");
      }
      if (open.length) lines.push("Open · "+name+" · Unproved comparisons · "+fields(open)+".");
    }
    const shown=new Set();
    for (const [i,changes] of observations.entries()) {
      const event=eventFor(c.routes[i]);
      for (const x of changes) shown.add("SQLite · "+c.operation+(c.routes[i].one?"":" #"+x.attemptId)+
        " queued "+x.sent+" = "+JSON.stringify(x.queued)+
        ". "+event+" with "+x.input+" = "+JSON.stringify(x.received)+" led to "+result+".");
    }
    lines.push(...shown);
  }
  return lines;
}
