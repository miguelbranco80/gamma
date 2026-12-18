import {requireThat} from "./load.mjs";
import {wire} from "./receipt-origin-model.mjs";

export function rule(d) {
  if (!d.bounds) return "No successful issue in this model.";
  const range=BigInt(Number.MAX_SAFE_INTEGER)*(d.type==="Nat"?1n:2n);
  const {lower:l,upper:u}=d.bounds,x=BigInt(l),y=BigInt(u);
  const expression=n=>wire(d.saved)+(n===0n?"":n>0n?" + "+n:" − "+(-n));
  const value=d.operation+"."+wire(d.sent).slice(5);
  if (x===y) return "Proved · "+value+" = "+expression(x)+".";
  if (x===-range && y===range)
    return d.signs.equal==="excluded"?"Proved · The two quantities cannot be equal.":"No bound tighter than the field type was proved.";
  return "Proved · "+(x===-range?"":expression(x)+" ≤ ")+value+(y===range?"":" ≤ "+expression(y))+".";
}

export function describe(direction,checks,trials) {
  const lines=[];
  for (const [i,d] of direction.entries()) {
    const label=d.from+" on "+d.event+" at L"+d.lines.join(", L");
    lines.push(label+" · "+d.operation+"."+wire(d.sent).slice(5)+" compared with "+wire(d.saved)+".", "  "+rule(d));
    const groups=trials.groups.filter(g=>g.row===i);
    for (const g of groups) {
      const set=Map.groupBy(g.samples,s=>s.saved);
      const [group]=[...set.values()].sort((a,b)=>b.length-a.length);
      if (!group || group.length<2) continue;
      const c=checks.find(r=>r.state===g.state && r.event===g.reply && r.field===g.field &&
        r.route===g.route && r.line===g.line && r.to===d.from);
      requireThat(c,"Missing reply exit");
      const points=group.sort((a,b)=>a.offer-b.offer).map(s=>s.offer+" → "+(s.call?s.sent:"no call"));
      lines.push("  SQLite · "+g.reply+" at L"+c.line+". The read request and saved value both stayed at "+group[0].saved+".",
        "    Only "+g.field+" varied. Reply → handoff on "+d.event+" · "+points.join(", ")+".");
      if (c.claims.viewNow==="excluded" && c.claims.viewLater==="excluded")
        lines.push("    Proved · From this same reply exit, all public views agree if both runs commit on matching later inputs and clocks.");
    }
    const deltas=groups.flatMap(g=>g.samples.map(s=>s.delta));
    if (d.bounds && d.bounds.lower!==d.bounds.upper && [d.bounds.lower,d.bounds.upper].every(n=>deltas.includes(n)))
      lines.push("  Across fresh runs, both limits were reached. Sent minus saved was "+d.bounds.lower+" and "+d.bounds.upper+".");
  }
  if (trials.attempts) {
    const missing=trials.attempts-trials.groups.reduce((n,g)=>n+g.samples.length,0);
    if (missing) lines.push("No validated result for "+missing+" proposals. These attempts remain open.");
  }
  return lines;
}
