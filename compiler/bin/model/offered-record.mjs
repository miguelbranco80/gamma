// Keep the two questions separate. A maximal quantity at an offer
// says nothing by itself about a request several decisions later.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {limits,offeredRecords,proveOfferedRecord} from "./offered-record-proof.mjs";
import {exampleOffers,inspectOffer} from "./offered-record-runs.mjs";
import {checkedQuantities} from "./quantity.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=({evidence,...rest})=>hash(JSON.stringify(rest));
const mismatch=err=>err instanceof RequestMismatch || err instanceof CoverageError;
const label=(digest,q,{claim,proof,trials})=>hash(JSON.stringify([digest,q.claim,q.reply,claim,proof,trials]));

export async function offeredOrders(compiler,file,digest,e,out) {
  const amounts=checkedQuantities(e,digest);
  if (!amounts.length) return;
  const rows=[], gaps=new Set(), explored={records:0,decisions:0,stores:0};
  const report={digest,rows,explored,limits,
    scope:"On fresh successful decisions, the last specified read handler entered the offer state before or in the write decision. Every listed kept field equals its value then, including through deferred replay. Other fields remain open.",
    assumptions:"Trust the compiler projection and Z3. The amount uses the linked read rule. Fresh SQLite runs end at the simulated adapter. No upgrades, recipient, delivery or permission guarantee."};
  try {
    const plan=inductionPlan(compiler,file,digest), p=await enforcedProgram(compiler,file);
    let fresh;
    search: for (const q of amounts) for (const c of offeredRecords(p,q)) {
      if (explored.records>=limits.records) {gaps.add("Record budget");break search;}
      explored.records++;
      try {
        const {claim,proof,script,stats}=proveOfferedRecord(plan,p,c);
        fresh??=await enforcedProgram(compiler,file,p);
        const trials=await exampleOffers(e,p,fresh,claim,q,explored,plan);
        requireThat(trials.length,"No handoff reached for "+c.operation);
        if (out) {
          proof.file="offered-record-"+(rows.length+1)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        const row={claim,proof,trials,stats};
        rows.push({...row,label:label(digest,q,row)});
      } catch (err) {
        if (mismatch(err)) throw err;
        gaps.add(err.message.slice(0,160));
      }
    }
    if (!explored.records) return;
    report.status=rows.length?"analyzed":"open";
    report.gaps=[...gaps];
    report.evidence=stamp(report);
  } catch (err) {
    report.status=mismatch(err)?"disagreement":"unverified";
    report.error=err.message.slice(0,180);
  }
  return report;
}

export function checkedOfferedRecords(e,digest) {
  const report=e.offeredRecords;
  try {
    if (!digest || report?.digest!==digest || report.status!=="analyzed" || report.evidence!==stamp(report)) return [];
    const amounts=checkedQuantities(e,digest);
    if (!report.rows.length || report.rows.length>limits.records) return [];
    for (const row of report.rows) {
      const {claim:c,proof,trials}=row;
      const q=amounts.find(x=>x.proof.digest===c.requires);
      if (!q || row.label!==label(digest,q,row) || !proof.digest || !c.sites.length ||
          !trials.length || trials.length>limits.samples || !c.fields.includes(c.quantity) ||
          !same(proof.expected,["sat","unsat","sat","unsat",...c.fields.map(k=>c.kept.includes(k)?"unsat":"sat")]) ||
          !same(c.kept,c.fields.filter(k=>c.kept.includes(k))) ||
          !["state","event","line","to"].every(k=>q.claim[k]===c[k]) ||
          q.claim.field.split(".").map(wireKey).join(".")!==c.at+"."+c.quantity) return [];
      for (const trial of trials) inspectOffer(c,q,trial);
    }
    return report.rows;
  } catch {return [];}
}

// Never describe a satisfiable countermodel on an overapproximation
// as a real difference. Only a matching SQLite observation can do that.
export function offeredRecordLines(e,digest,{changesOnly=false}={}) {
  const amounts=checkedQuantities(e,digest);
  return checkedOfferedRecords(e,digest).flatMap(({claim:c,trials})=>{
    const q=amounts.find(x=>x.proof.digest===c.requires);
    const name=c.operation+c.sent.slice(4), path=c.at.slice(6)||c.record;
    const source=c.state+" + "+c.event;
    const open=c.fields.filter(k=>!c.kept.includes(k));
    const kept=!open.length?"every field":c.kept.length?"{"+c.kept.join(", ")+"}":undefined;
    const lines=["Proved · From a fresh start, "+name+" can queue only after "+source+" made an offer."+
      (kept?" It copies "+kept+" from the last offered "+path+", including on replay.":"")];
    if (open.length) lines.push("Open · Equality of "+name+" is unproved for "+open.join(", ")+".");
    const seen=trials.map(t=>inspectOffer(c,q,t));
    const changes=[];
    for (const k of open) {
      const i=seen.findIndex(x=>x.changed.includes(k));
      if (i<0) continue;
      const {sent,offered,replayed}=seen[i], t=trials[i];
      const value=v=>JSON.stringify(k.split(".").reduce((x,n)=>x[n],v));
      const route=t.order.find(x=>x.queued.includes(t.call.attemptId));
      const step=route.input.kind+(replayed?" on replay":"");
      if (changesOnly) changes.push("SQLite · "+name+"."+k+" · offered "+value(offered)+
        ", handed "+value(sent)+" to the adapter on "+step+".");
      else changes.push("SQLite · "+source+" offered "+k+" = "+value(offered)+". "+step+
        " sent "+name+"."+k+" = "+value(sent)+" to the adapter.");
    }
    if (changesOnly) return changes;
    if (changes.length) lines.push(...changes);
    else {
      const replay=seen.filter(x=>x.replayed).length;
      lines.push("SQLite · "+name+" matched on "+seen.length+" handoff"+(seen.length===1?"":"s")+
        (replay?", including "+replay+" queued during replay":"")+".");
    }
    return lines;
  });
}
