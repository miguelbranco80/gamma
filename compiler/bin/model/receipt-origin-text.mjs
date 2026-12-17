import {checkedReceiptOrigins} from "./receipt-origin.mjs";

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
  for (const {claim:c,observations} of checkedReceiptOrigins(e,digest)) {
    const result=resultName(c.selector), all=c.routes.every(r=>r.one);
    const eventFor=({event,state})=>c.routes.some(x=>x.event===event && x.state!==state)?
      state+" + "+event:event;
    if (changesOnly) {
      for (const [i,changes] of observations.entries()) {
        const x=changes[0];
        if (!x) continue;
        const path=x.sent.replace(/^sent/,c.operation);
        const outcome=c.selector.field?c.selector.field.replace(/^saved/,"next")+" = "+JSON.stringify(c.selector.literal):result;
        lines.push("SQLite · "+path+" = "+JSON.stringify(x.queued)+" → "+eventFor(c.routes[i])+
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
    const groups=Map.groupBy(c.routes,r=>JSON.stringify([r.one,r.pairs,missing(r)]));
    for (const group of groups.values()) {
      const route=group[0];
      const name=c.only && groups.size===1?"At that entry":"From a fresh start, on entry to "+result+
        " via "+group.map(r=>r.state+" + "+r.event).join(" or ");
      if (!route.one) {
        lines.push("Open · "+name+" · Cannot establish a single "+c.operation+" request.");
        continue;
      }
      const same=fields(route.pairs.filter(x=>x.equal));
      const open=missing(route);
      const facts=[!c.only || !all?queue:"",same].filter(Boolean).join(" · ");
      if (facts) lines.push("Proved · "+name+" · "+facts+".");
      if (open.length) lines.push("Open · "+name+" · Unproved comparisons · "+fields(open)+".");
    }
    for (const [i,changes] of observations.entries()) {
      const event=eventFor(c.routes[i]);
      for (const x of changes) lines.push("SQLite · "+c.operation+" queued "+x.sent+" = "+JSON.stringify(x.queued)+
        ". "+event+" with "+x.input+" = "+JSON.stringify(x.received)+" led to "+result+".");
    }
  }
  return lines;
}
