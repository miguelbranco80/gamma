// Single-file analysis. No owner contract, examples or comparison version.
import { choices, proveChoice } from "./choice-proof.mjs";
import { checkChoiceExamples,examples } from "./choice-replay.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash,requireThat,wireKey } from "./load.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = {groups:4,routes:32,fields:24,depth:4,queries:512,bytes:8<<20,
  paths:8,replays:36,elapsedMs:30*86400000};

export async function choiceLaws(compiler,file,digest,out) {
  const gaps = new Set(), explored = {queries:0,paths:0,replays:0};
  const report = {status:"unverified",bounds,explored,rows:[],
    scope:"One handler on validated data. Hold all other saved data, context, input and time fixed. A record qualifies if, with the other slot empty, the decision selects it unchanged. A selection is one request of the named operation with this whole argument, or the indicated next state and its entire value.",
    limits:"Checks the source decision, including projected evaluations. Trusts the compiler, scalar translation and Z3. No proof of reachability, delivery, earlier admission, provenance of a saved record or intended policy. SQLite examples use simulated adapters."};
  try {
    const plan = inductionPlan(compiler,file,digest);
    if (!plan.states.some(s=>Object.keys(s.slots??{}).filter(k=>/^saved\.[^.]+\.#isSome$/.test(k)).length>=2)) return;
    report.digest = plan.digest;
    const p = await enforcedProgram(compiler,file);
    requireThat(p.info.digest===plan.digest,"Program changed before choice analysis");
    const jobs = choices(plan,p,bounds,gaps);
    if (!jobs.length && !gaps.size) return;
    const fresh = await program(compiler,file,p);
    for (const [i,job] of jobs.entries()) {
      const {row} = job;
      report.rows.push(row);
      try {
        const q = proveChoice(plan,p,job,bounds,explored,out,i);
        await examples(plan,p,fresh,q,bounds,explored,gaps);
      } catch (e) {
        if (e instanceof RequestMismatch) throw e;
        row.reason = e.message.slice(0,180);
      }
    }
    report.status = "analyzed";
  } catch (e) {
    report.status = e instanceof RequestMismatch ? "disagreement" : "unverified";
    report.error = e.message.slice(0,180);
    for (const row of report.rows) row.status = "open";
  }
  const result={...report,gaps:[...gaps]};
  return {...result,evidence:hash(JSON.stringify(result))};
}

function priority({path,type,order}) {
  const low = order==="ascending";
  const word = type==="Instant" ? (low ? "earlier" : "later") : low ? "lower" : "higher";
  return word+" "+path;
}

function message(row) {
  const [a,b] = row.slots;
  const output = row.operation ? row.operation+"."+row.field : row.to;
  if (row.requiresBoth) return row.event+" in "+row.state+(row.operation ? " queues "+row.operation : " reaches "+row.to)+
    " only if "+a+" and "+b+" are both present.";
  const rule = [...row.order.map(priority),...(row.tie ? [row.tie] : [])].join(", then ");
  return row.event+" · If "+a+" and "+b+" would each win alone, "+output+" takes "+rule+".";
}

export function choiceShort(result) {
  if (!result) return [];
  if (result.status==="disagreement") return ["SQLite and the choice analysis disagree. "+result.error];
  if (result.status!=="analyzed") return [];
  return result.rows.filter(row=>row.status==="proved").slice(0,1).map(message);
}

function example(row,x) {
  const show = (record,i)=>row.slots[i]+" ("+row.order.map(({path})=>
    path+" "+path.split(".").reduce((v,k)=>v[wireKey(k)],record)).join(", ")+")";
  if (x.kind==="both") return "With both, selected "+x.selected+". With either alone, no selection.";
  if (!row.order.length) return "Both present → "+x.selected+".";
  return x.pair.map(show).join(" vs ")+ " → "+x.selected+".";
}

export function choiceFull(result) {
  if (!result) return [];
  if (result.status==="disagreement") return choiceShort(result);
  if (result.status!=="analyzed") return ["Choice check unavailable. "+result.error];
  const lines = [];
  for (const row of result.rows) {
    if (row.status!=="proved") {
      lines.push("Choice unconfirmed at "+row.event+" (L"+row.line+"). "+(row.reason??"Missing SQLite examples."));
      continue;
    }
    lines.push(message(row));
    if (row.guards) lines.push("  The entire request matches the successful solo request, including the inputs to "+row.guards.join(", ")+".");
    if (!row.requiresBoth) lines.push("  The whole record must be selected unchanged. The time, input and all other saved data stay fixed.");
    const cases = new Map();
    for (const x of row.examples) {
      // Show a conflicting pair and let the secondary key overrule the
      // last tie preference. The machine report retains both directions.
      const prior = cases.get(x.field);
      if (!prior || (x.kind==="tradeoff" && prior.kind!=="tradeoff") ||
          (x.kind==="priority" && prior.kind==="priority" && prior.selected===row.tie)) cases.set(x.field,x);
    }
    for (const x of cases.values()) lines.push("  SQLite · "+example(row,x));
  }
  return lines;
}

// A decision view can be regenerated from a saved report. Keep the rule
// with the exact handler and compile that supplied the triples.
export function checkedChoices(result,digest) {
  if (!digest || result?.digest!==digest || result.status!=="analyzed") return [];
  try {
    const {evidence,...body}=result;
    if (hash(JSON.stringify(body))!==evidence) return [];
    return body.rows.filter(r=>r.status==="proved").map(row=>{
      checkChoiceExamples(row);
      const {state,event,line}=row;
      return {state,event,line,message:message(row)};
    });
  } catch { return []; }
}
