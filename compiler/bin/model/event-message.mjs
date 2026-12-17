// A pair is an example about the entire queued request. A failed
// search makes no statement about other inputs or recipient behavior.
import {enforcedProgram} from "./compare-rules.mjs";
import {bounds,joins,pairedHistories,sameMessage} from "./event-message-history.mjs";
import {checkedRules} from "./event-replay.mjs";
import {eventRule} from "./event-rules.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";

const stamp=(digest,{evidence,...row})=>hash(JSON.stringify([digest,row]));

export async function messagePairs(compiler,file,digest,report) {
  if (!report || report.status!=="analyzed" || report.digest!==digest) return;
  const rows=[],explored={rules:0,assignments:0,stores:0};
  const result={status:"sampled",digest,rows,explored,bounds,
    scope:"Each example pairs two fresh SQLite histories with simulated replies and clocks. The entire queued request matches, including operation and timing.",
    limits:"One split per separator and a bounded search for earlier input fields. No claim about delivery, business intent or other inputs."};
  try {
    if (![...report.rows,...(report.direct??[])].some(r=>r.status==="proved" && !joins(r.claim).next().done)) return;
    const jobs=checkedRules(report,digest,{direct:true}).filter(r=>!joins(r.claim).next().done);
    if (!jobs.length) return;
    const plan=inductionPlan(compiler,file,digest,{events:true});
    const p=await enforcedProgram(compiler,file),fresh=await enforcedProgram(compiler,file,p);
    for (const row of jobs) {
      if (explored.rules>=bounds.rules || explored.stores>=bounds.stores ||
          explored.assignments>=bounds.assignments) break;
      const h=plan.handlers.find(x=>x.from===row.state && x.event===row.event && x.line===row.line);
      const {claim,script,expected}=eventRule(plan,p,h);
      explored.rules++;
      requireThat(hash(script)===row.proof.digest && same(expected,row.proof.expected) &&
        JSON.stringify(claim)===JSON.stringify(row.claim),"Changed event proof or assignment");
      for (const job of joins(claim)) {
        const pair=await pairedHistories(p,fresh,row,job,explored);
        if (!pair) continue;
        pair.proof=row.proof.digest;
        pair.evidence=stamp(digest,pair);
        rows.push(pair);
        break;
      }
    }
  } catch (e) {
    result.status=e instanceof RequestMismatch?"disagreement":"unverified";
    result.error=e.message.slice(0,180);
    rows.length=0;
  }
  return result;
}

export function messagePairLines(result,digest) {
  if (!digest || result?.digest!==digest || result.status!=="sampled") return [];
  const lines=[];
  for (const row of result.rows) {
    if (!row.proof || row.evidence!==stamp(digest,row) || !sameMessage(row)) continue;
    const {keys,field,operation,event,histories:[a,b]}=row;
    const pair=e=>"("+keys.map(k=>JSON.stringify(observed({saved:e.prior.value,
      input:e.inputs.at(-1).event.payload},k))).join(", ")+")";
    const text=JSON.stringify(observed({sent:a.request.payload},field));
    const ms=a.inputs.at(-1).atMs;
    const when=event+(ms?" at "+ms+"ms":"");
    const example=["Two SQLite runs queued the same "+operation+" request on "+when+". "+field+" = "+text+".",
      keys.join(" and ")+" were "+pair(a)+" in one run and "+pair(b)+" in the other."];
    if (example.every(s=>s.length<=126 && !/[\u2028\u2029]/.test(s))) lines.push(...example);
  }
  return lines;
}
