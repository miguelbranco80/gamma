// Write comparisons without a selected event, site or occurrence.
// Keep a record implication between runs separate from stability of the
// entire payload through subsequent writes of one fresh instance.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { RequestMismatch } from "./replay-commands.mjs";
import { prefixLimits, solve } from "./source-prefix.mjs";
import { path, value, writeHistory, writeJobs } from "./token-write-history.mjs";
import { writerQuery } from "./token-write-queries.mjs";
import { tryLaunch, writeRuns } from "./token-write-runs.mjs";

const bounds={steps:prefixLimits.steps,suffix:prefixLimits.steps,elapsedMs:prefixLimits.elapsedMs,
  arguments:4,payloads:2,replay:0,prefixes:3,fields:48,sites:16,operations:4,states:48,writes:128,
  paths:384,facts:2048,bytes:2<<20,searchMs:3000,callMs:1000,questions:6,decisions:144,replays:12};
const stamp=report=>hash(JSON.stringify(report));
const inventory=plan=>plan.handlers.map(h=>[h.from,h.event,h.line,h.routes.map(r=>[r.to,r.entered,r.line,
  r.sends.map(s=>[s.operation,s.kind,s.line,s.shape,s.when==="true"])])]);
const body=w=>w.call.payload;
const resolve=(row,[run,i])=>row.runs[run].writes[i];

function pair(row,field) {
  const {runs,records}=row;
  const all=runs.flatMap((run,i)=>run.writes.map((_,j)=>[i,j]));
  let sample;
  for (const [i,left] of all.entries()) for (const right of all.slice(i+1)) {
    const across=left[0]!==right[0];
    if (across!==!!field) continue;
    const a=body(resolve(row,left)), b=body(resolve(row,right));
    if (field && same(value(a,field),value(b,field))) continue;
    const matching=records.every(k=>same(a[k],b[k]));
    const changed=Object.keys(a).filter(k=>!same(a[k],b[k]));
    const equalStart=same(runs[left[0]].inputs[0].init,runs[right[0]].inputs[0].init);
    const candidate={left,right,matching,changed,equalStart};
    // Prefer a concrete refutation. Otherwise exercise the first and
    // last observed occurrences, not just two copies of the first site.
    if (across ? matching : changed.length) return candidate;
    if (!sample || (left[0]===sample.left[0] && left[1]===sample.left[1] && right[1]>sample.right[1]))
      sample=candidate;
  }
  return sample;
}

function corroborate(x,{operation,runs},field,held) {
  const observed=[];
  function check(run) {
    if (!run) return;
    const writes=[run.request,...run.others??[],run.write].filter(c=>c?.kind===operation);
    for (const {payload} of writes) {
      if (!field && !same(payload,writes[0].payload))
        throw new RequestMismatch("Different payloads already occurred in one exchange");
      if (!field) continue;
      const record=held.map(k=>value(payload,k)), sent=value(payload,field);
      if (observed.some(o=>same(record,o.record) && !same(sent,o.sent)))
        throw new RequestMismatch("Another exchange contradicts the record implication");
      observed.push({record,sent});
    }
  }
  for (const r of x?.rows??[]) {
    check(r.example);
    for (const v of r.recordTraces??[]) check(v);
    for (const v of r.pairs??[]) { check(v.before); check(v.after); }
  }
  for (const r of x?.tokenPairs?.rows??[]) { check(r.before); check(r.after); }
  for (const run of runs) check({others:run.writes.map(w=>w.call)});
}

function compare(plan,job,model,row,field,example,x,ask,out,name) {
  const a=resolve(row,example.left), b=resolve(row,example.right);
  let query=writerQuery(plan,job,model,a,b,field);
  const differs=field ? example.matching : !!example.changed.length;
  let script=query.certify(), answer=ask(script), usesFirst;
  if (field && !differs && answer==="sat\nsat" && row.within?.status==="identical") {
    query=writerQuery(plan,job,model,a,b,field,row.within);
    script=query.certify();
    answer=ask(script);
    usesFirst=row.within.proof.digest;
  }
  if (answer.startsWith("unsat") || differs && answer==="sat\nunsat")
    throw new RequestMismatch("The write proof disagrees with a SQLite payload");
  const result={...(field && {field:field.slice(5)}),pair:example};
  if (differs) return {...result,status:field?"varies":"different"};
  if (answer!=="sat\nunsat") return {...result,status:"open",reason:"An abstract difference remains possible",
    ...(!field && answer==="sat\nsat" && {hints:query.hints(ask)})};
  let held=job.nested;
  if (field && held.length>1 && held.length<=16) {
    const replies=ask(query.singletons()).split("\n");
    const i=replies.slice(1).indexOf("unsat");
    if (replies.length===held.length+1 && replies[0]==="sat" && i>=0) {
      held=[held[i]];
      script=query.certify(held);
      requireThat(ask(script)==="sat\nunsat","Could not recheck the smaller record premise");
    }
  }
  corroborate(x,row,field,held);
  const proof={digest:hash(script),requires:model.history.proof.digest,expected:["sat","unsat"],...(usesFirst && {usesFirst})};
  if (out) {
    proof.file=name+".smt2";
    writeFileSync(join(out,proof.file),script,{flag:"wx"});
  }
  return {...result,status:field?"determined":"identical",proof,...(field && {held:held.map(k=>k.slice(5))})};
}

export function hasTokenWrites(plan) {
  return plan.handlers.some(h=>h.routes.some(r=>r.sends.some(s=>s.kind==="write" &&
    Object.keys(s.shape).some(k=>/^sent\.\w+\./.test(k)) && Object.keys(s.shape).some(k=>/^sent\.\w+$/.test(k)))));
}

export async function tokenWrites(compiler,exchange,x,p,out) {
  if (p.writerTrials || p.machine.local && !(p.machine.local.role==="task" && p.replayWriter) ||
      !hasTokenWrites(exchange)) return;
  const rows=[], gaps=new Set();
  const explored={calls:0,decisions:0,replays:0,rejected:0,guarded:0,questions:0};
  const result={status:"unverified",digest:exchange.digest,rows,explored,bounds,
    scope:"All new writes of the operation on successful decisions from fresh starts. Across two runs only the named records must match. Within a run compare complete payloads of any two writes, including retries and replay.",
    limits:"The proof trusts the checked compiler projections and Z3. Payloads exclude attempt identities, timeouts and cutoffs. No migration, delivery, permission or recipient effect. Hypothetical replies and bounded SQLite histories illustrate a proof or establish a difference. A missing example is inconclusive."};
  const deadline=performance.now()+bounds.searchMs;
  function ask(script) {
    const left=Math.floor(deadline-performance.now());
    requireThat(left>0,"Write comparison budget exhausted");
    explored.calls++;
    return solve(script,bounds,Math.min(left,bounds.callMs));
  }
  try {
    const plan=inductionPlan(compiler,p.info.file,p.info.digest,{events:true});
    requireThat(plan.digest===exchange.digest && (!x || x.program?.digest===plan.digest && x.status==="analyzed") &&
      !p.info.ignoredEnforcements && same(inventory(plan),inventory(exchange)),"Different build or write inventory");
    const jobs=writeJobs(plan,p,bounds,gaps);
    if (!jobs.length) return gaps.size ?
      {...result,gaps:[...gaps],error:"No complete record and separate scalar projection"} : undefined;
    for (const job of jobs) {
      const {operation,inventory:sites,records}=job;
      const runs=await writeRuns(plan,p,x,job,bounds,explored,gaps);
      const row={operation,sites,records,fields:job.fields.map(k=>k.slice(5)),runs,across:[]};
      const index=rows.push(row)-1;
      const size=()=>runs.reduce((n,r)=>n+r.writes.length,0);
      if (size()>bounds.writes) { row.reason="Too many recorded writes"; gaps.add("write samples"); continue; }
      const candidates=[undefined,...job.scalars];
      if (!candidates.some(field=>pair(row,field))) { row.reason="No comparison confirmed in SQLite"; continue; }
      const model=writeHistory(plan,job,out,index,bounds);
      row.history=model.history;
      for (const field of candidates) {
        const example=pair(row,field);
        if (!example) continue;
        if (explored.questions>=bounds.questions) { gaps.add("write questions"); break; }
        const name="token-write-"+index+"-"+explored.questions++;
        let {hints,...answer}=compare(plan,job,model,row,field,example,x,ask,out,name);
        if (hints) {
          const more=await tryLaunch(p,row,hints,bounds,explored,gaps);
          if (more) {
            runs.push(...more);
            requireThat(size()<=bounds.writes,"Too many recorded writes after a proposed launch");
            answer=compare(plan,job,model,row,field,pair(row,field),x,ask,out,name);
          }
        }
        if (field) row.across.push(answer);
        else row.within=answer;
      }
    }
    result.status="analyzed";
    result.gaps=[...gaps];
    result.evidence=stamp(result);
  } catch (error) {
    result.status=error instanceof RequestMismatch ? "disagreement" : "unverified";
    result.error=error.message.slice(0,200);
  }
  return result;
}

function checked(row,answer) {
  const field=answer.field && "sent."+answer.field;
  if (answer.status==="open" || !same(answer.pair,pair(row,field))) return false;
  const differs=field ? answer.pair.matching : !!answer.pair.changed.length;
  if (differs) return !answer.proof && answer.status===(field?"varies":"different");
  return answer.status===(field?"determined":"identical") && answer.proof?.digest &&
    answer.proof.requires===row.history?.proof?.digest && same(answer.proof.expected,["sat","unsat"]) &&
    (!answer.proof.usesFirst || !!field && row.within?.status==="identical" &&
      answer.proof.usesFirst===row.within.proof?.digest && checked(row,row.within)) &&
    same(row.history?.proof.expected,["sat","unsat"]) &&
    (!field || answer.held?.length && answer.held.every(k=>k.includes(".") && row.records.includes(path("sent."+k)[0])));
}

// Suppress only the exact same two direct handoffs already shown by the
// narrower check. A different occurrence, including a retry, stays visible.
function duplicate({tokenPairs:direct,rows},row,a,digest) {
  if (a.status!=="varies" || direct?.status!=="analyzed" || direct.digest!==digest) return false;
  const {evidence,...data}=direct;
  if (stamp(data)!==evidence) return false;
  const {left,right}=a.pair;
  function matches(ref,s) {
    const w=resolve(row,ref);
    return same(s?.write,w.call) && same(s.inputs,row.runs[ref[0]].inputs.slice(0,w.step+1));
  }
  return direct.rows.some(d=>{
    const source=rows?.[d.group];
    return d.status==="varies" && d.operation===row.operation && d.field===a.field &&
      !d.fixedReply && d.pair?.onlyField && d.pair?.sameRecords && source?.direct && !source.later &&
      !source.reason && source.operation===d.operation && source.event===d.event && source.receivedIn===d.receivedIn &&
      same(source.example ?? source.pairs?.[0]?.before,d.before) &&
      (matches(left,d.before) && matches(right,d.after) || matches(right,d.before) && matches(left,d.after));
  });
}

export function tokenWriteLines({current,currentInduction:p,currentExecutions:r,currentExchanges:x},{brief=false,omitDirect=false,changesOnly=false,acrossOnly=false}={}) {
  const report=x?.tokenWrites;
  if (report?.status!=="analyzed" || current?.status!=="analyzed" || x.status!=="analyzed" ||
      p?.status!=="proved" || r?.status!=="sampled" || !report.digest ||
      [p.digest,r.program?.digest,x.program?.digest].some(d=>d!==report.digest)) return [];
  const {evidence,...data}=report;
  if (stamp(data)!==evidence) return [];
  const lines=[];
  for (const row of report.rows) {
    if (!row.runs.length) continue;
    const op=row.operation, records=row.records.join(" and ");
    if (!changesOnly) for (const a of row.across) if (checked(row,a)) {
      const single=!row.within && row.sites.length===1;
      if ((omitDirect || single) && duplicate(x,row,a,report.digest)) continue;
      if (single && a.status==="determined" && x.tokenPairs?.rows?.some(d=>
          d.operation===op && d.field===a.field && d.status===a.status)) continue;
      const field=path("sent."+a.field).join(".");
      if (a.status==="determined") {
        const sufficient=a.held.map(k=>path("sent."+k).join(".")).join(" and ");
        lines.push("Across fresh runs, the same "+records+" requires the same "+field+" on every "+op+" write.",
          "Matching "+sufficient+" suffices, including on retries.");
      } else {
        const key="sent."+a.field, show=ref=>JSON.stringify(value(body(resolve(row,ref)),key));
        const {left,right,equalStart,changed}=a.pair;
        const fixed=Object.keys(body(resolve(row,left))).filter(k=>!changed.includes(k)).join(" and ");
        const values=show(left).length+show(right).length<=56 ? field+" "+show(left)+" vs "+show(right) :
          "different "+field+" values";
        lines.push("SQLite · "+op+" in two fresh runs · same "+fixed+" · "+values+".",
          equalStart ? "The runs started with identical inputs." : "The runs started with different inputs.");
      }
    }
    const a=row.within;
    if (!acrossOnly && a && (!changesOnly || a.status==="different") && checked(row,a)) {
      const {left,right,changed}=a.pair;
      const values=[left,right].map(ref=>body(resolve(row,ref))[changed[0]]);
      const detail=changed.length===1 && values.every(Number.isSafeInteger) ? " ("+values.join(" → ")+")" : "";
      lines.push(a.status==="identical" ?
        "Within each fresh run, every "+op+" write carries the same payload." :
        "SQLite · One run · "+op+" writes "+(left[1]+1)+" and "+(right[1]+1)+" differed in "+changed.join(" and ")+detail+".");
    }
  }
  if (!brief) return lines;
  return lines.slice(0,3).every(s=>s.length<=126) ? lines.slice(0,3) : [];
}
