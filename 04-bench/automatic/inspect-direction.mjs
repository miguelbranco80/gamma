// One source file. No expected values, second release or companion files.
// This research command deliberately keeps proofs and examples separate.
import {mkdirSync,writeFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {sourceFacts} from "../../compiler/bin/model/induction.mjs";
import {requireThat} from "../../compiler/bin/model/load.mjs";
import {wire} from "../../compiler/bin/model/receipt-origin-model.mjs";
import {checkedInfluence,replyInfluence} from "../../compiler/bin/model/reply-influence.mjs";
import {influenceExamples} from "../../compiler/bin/model/reply-influence-run.mjs";
import {requestEchoes} from "../../compiler/bin/model/request-echoes.mjs";
import {requestDirections,checkedDirections} from "../../compiler/bin/model/request-direction.mjs";
import {directionTrials} from "../../compiler/bin/model/request-direction-run.mjs";

function rule(d) {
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

export async function inspect(compiler,file,out) {
  const facts=sourceFacts(compiler,file);
  const direction=await requestDirections(compiler,file,facts,out);
  const rows=checkedDirections(direction,facts.digest,out);
  requireThat(rows.length,direction?.error??"No supported numeric comparison");
  const echoes=await requestEchoes(compiler,file,facts.digest,out);
  const analysis=echoes && await replyInfluence(compiler,file,facts.digest,out,echoes);
  const checks=checkedInfluence(analysis,facts.digest,out);
  const examples=checks.length?await influenceExamples(compiler,file,analysis,out):undefined;
  const trials=examples?await directionTrials(compiler,file,direction,analysis,examples.results,out):{groups:[],attempts:0};
  const lines=describe(rows,checks,trials);
  if (!checks.length && echoes) lines.push("Reply variation remains open. "+(analysis?.error??echoes.error??"No checked reply."));
  lines.push("Bounds concern successful queues. SQLite handoffs use simulated services. No delivery or authorization claim.");
  return {direction,echoes,analysis,examples,trials,lines};
}

if (process.argv[1] && resolve(process.argv[1])===import.meta.filename) {
  const [, ,file,out]=process.argv;
  requireThat(file,"Pass a Gamma file and, optionally, a new output directory");
  if (out) mkdirSync(out);
  const result=await inspect(resolve(import.meta.dirname,"../../compiler/bin/gamma"),file,out);
  if (out) writeFileSync(join(out,"direction.json"),JSON.stringify(result,null,2)+"\n",{flag:"wx"});
  console.log(result.lines.join("\n"));
}
