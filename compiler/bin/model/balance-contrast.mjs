// Search for a visible distinction erased by the next request or reply.
// The solver suggests two scripts. Only guarded SQLite commits establish
// that the same stored rows can follow two different public numbers.
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {checkEarly} from "./early-input-run.mjs";
import {eventTransaction} from "./event-transaction.mjs";
import {and,or} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {hash,requireThat,same,wireKey} from "./load.mjs";
import {copy,link,saved,start} from "./order-formula.mjs";
import {change} from "./receipt-run.mjs";
import {outbox,snapshot,RequestMismatch} from "./replay-commands.mjs";
import {directReplyStep} from "./reply-prefixes.mjs";
import {replyFields} from "./reply-totals.mjs";
import {model} from "./solver-values.mjs";
import {inputsFor,valid} from "./source-inputs.mjs";
import {rename,solve} from "./source-prefix.mjs";

const limits={paths:12,edges:128,bytes:8<<20,maxInput:8};
const stamp=({evidence,...body})=>hash(JSON.stringify(body));
const numeric=v=>Number.isSafeInteger(v)&&v>=0;

function* paths(plan) {
  const edges=plan.handlers.flatMap(h=>h.routes.map((r,i)=>({h,r,i})));
  requireThat(edges.length<=limits.edges,"Large reply inventory");
  for (const init of edges) if (!init.h.from && !init.r.sends.length) {
    const ready=init.r.to;
    const numbers=replyFields(plan.states.find(s=>s.tag===ready).shape,"saved");
    if (!numbers.length) continue;
    const calls=edges.filter(({h,r})=>h.from===ready && plan.callers.includes(h.event) &&
      r.sends.length===1 && r.sends[0].kind==="write");
    const pairs=[];
    for (const ask of calls) for (const ack of edges) {
      if (ack.h.from!==ask.r.to || ack.r.to!==ready || ack.r.sends.length ||
          !ack.h.event?.startsWith(ask.r.sends[0].operation+"::") ||
          !replyFields(ack.h.shape,"input").length) continue;
      pairs.push({ask,ack});
    }
    for (const different of [true,false]) for (const a of pairs) for (const b of pairs) {
      if ((a.ask!==b.ask)!==different) continue;
      for (const field of replyFields(a.ack.h.shape,"input"))
        yield {path:[init,a.ask,a.ack,b.ask,b.ack],field,numbers};
    }
  }
}

// Two launches, each followed by two caller/reply pairs. Share every
// input except one number on the first reply. Omitted terms can produce
// unusable suggestions. The actual handoffs and views decide the match.
function suggest(plan,{path,field,numbers},header) {
  const clauses=[],variables=[],rows=[];
  for (const j of [0,5]) for (const [i,{h,i:route}] of path.entries()) {
    const row=copy(h,j+i),r=row.routes[route],v=row.vars;
    rows.push({r,v});
    clauses.push(row.domain,r.when,"(= "+v.now+" 0)");
    if (i) clauses.push(link(v,rows[0].v,start),link(v,rows[i+j-1].r.updates,saved));
    for (const [k,id] of Object.entries(v)) {
      if (k==="now" || saved(k) || i && start(k)) continue;
      if (j && (i!==2 || k!==field)) {
        clauses.push("(= "+id+" "+rows[i].v[k]+")");
        continue;
      }
      const t=h.shape[k]??h.slots?.[k];
      const type=t==="String"?"string":t==="Bool"?"boolean":"number";
      variables.push({id,field:j+i+":"+k,type});
      if (t==="Nat") clauses.push("(<= 1 "+id+" "+limits.maxInput+")");
    }
  }
  const a=rows[2].r.updates,b=rows[7].r.updates;
  clauses.push("(< "+rows[2].v[field]+" "+rows[7].v[field]+")",
    or(numbers.flatMap(k=>a[k] && b[k]?["(distinct "+a[k]+" "+b[k]+")"]:[])),
    link(rows[4].r.updates,rows[9].r.updates,saved));
  const script=header+"(assert "+and(clauses)+")\n(check-sat)\n";
  if (solve(script,limits)!=="sat") return;
  const answer=solve(script+"(get-value ("+variables.map(v=>v.id).join(" ")+"))\n",limits);
  requireThat(answer.startsWith("sat\n"),"Missing paired assignment");
  return model({variables,strings:plan.strings},answer.slice(4));
}

function trace(p,{path,field},values,right,gaps) {
  const steps=[];
  for (const [i,{h,r}] of path.entries()) {
    const frame=steps.at(-1)?.frame,fields={now:0};
    for (const k of Object.keys(h.vars)) {
      const value=values[(right && i===2 && field===k?7:i)+":"+k];
      if (value!==undefined) fields[k]=value;
    }
    const x=inputsFor(p,{event:h.event,fields},frame,gaps).find(a=>valid(p,a));
    if (!x) return;
    const s=directReplyStep(p,frame,x,gaps);
    if (!s || s.frame.state.tag!==r.to || s.observation.emits.length || s.frame.deferred.length ||
      s.frame.timers.length || s.frame.pending.length!==i%2 ||
      s.queued.flat().length!==i%2 || s.queued.flat().some(c=>c.readonly || c.safeUntilMs!=null)) return;
    steps.push(s);
  }
  return steps;
}

async function run(p,steps) {
  const images=[];
  const {calls,commits,requests}=await eventTransaction(p,steps,0,{validation:true,
    inspectCommit(db,i) {
      if (i<2) return;
      const run={store:{db}};
      const rows=snapshot(run);
      if (i===3) {
        const active=outbox(run);
        checkEarly(active.length===2 && active[0].status==="Settled" && active[1].status==="Pending",
          "Expected a pending second request");
      }
      rows.push(db.prepare("SELECT * FROM runtime_requirements ORDER BY rowid").all());
      images.push(rows);
    }});
  checkEarly(calls.length===2 && requests.length===2 && requests.every(x=>x.status==="Settled") &&
    images.length===3,
    "Expected two separate, settled handoffs");
  const record={inputs:commits.map(c=>c.input),calls,requests,images,
    stages:commits.slice(2).map(({state,views})=>({state,views}))};
  checkEarly(recorded(record),"Stored decision or request differs from committed history");
  return record;
}

// Re-read the saved evidence before describing it. In particular, two
// reports missing the same table or the same pending request must not
// pass merely because the remaining arrays are identical.
function recorded({inputs,calls,requests,images,stages}) {
  if (inputs.length!==5 || inputs.some(x=>x.atMs!==0) || calls.length!==2 || requests.length!==2 ||
      images.length!==3 || stages.length!==3) return false;
  for (const [i,{instanceId,atMs,boot,...c}] of calls.entries()) {
    const {event}=inputs[2+i*2];
    if (atMs!==0 || boot!==1 || !instanceId || c.readonly || c.attemptId!==i+1 || c.claimGen!==1 ||
        !same(requests[i],{...c,status:"Settled"}) || !event.kind.startsWith(c.kind+"::") ||
        c.attemptId!==event.attemptId || c.claimGen!==event.claimGen) return false;
  }
  return images.every((tables,i)=>{
    if (tables.length!==7 || !tables.every(Array.isArray)) return false;
    const [envelopes,outbox]=tables;
    if (envelopes.length!==1 || envelopes[0].id!==calls[0].instanceId ||
        !same(JSON.parse(envelopes[0].state_json),stages[i].state) || outbox.length!==(i===0?1:2)) return false;
    return outbox.every((row,j)=>{
      const call=calls[j],waiting=i===1 && j===1;
      return row.instance_id===call.instanceId && row.attempt_id===call.attemptId && row.kind===call.kind &&
        same(JSON.parse(row.payload_json),call.payload) && row.timeout_ms===call.timeoutMs &&
        row.safe_until_ms===call.safeUntilMs && row.readonly===0 && row.status===(waiting?"Pending":"Settled") &&
        row.claim_gen===(waiting?0:call.claimGen);
    });
  });
}

function compare(left,right,field) {
  if (!recorded(left) || !recorded(right)) return;
  const diff=change(left.inputs,right.inputs,true);
  const visible=change(left.stages[0].views,right.stages[0].views,true);
  if (!same(left.requests,right.requests) || !same(left.calls,right.calls) ||
      same(left.images[0],right.images[0]) || !same(left.images[2],right.images[2]) ||
      !same(left.stages[2],right.stages[2]) || !visible || !diff ||
      !same(diff.path,["2","event","payload",...field.split(".").slice(1).map(wireKey)])) return;
  const final=visible.path.reduce((v,k)=>v?.[k],left.stages[2].views);
  if (![visible.before,visible.after,final,diff.before,diff.after].every(numeric)) return;
  const sameWait=same(left.images[1],right.images[1]);
  if (sameWait!==same(left.stages[1],right.stages[1])) return;
  return {diff,visible,final,sameWait};
}

export async function balanceContrast(compiler,file,digest,e) {
  const f=e?.currentInduction,x=e?.currentExecutions,b=f?.replyBalances;
  if (!digest || f?.status!=="proved" || f.digest!==digest || x?.status!=="sampled" ||
      x.program?.digest!==digest || !["open","proved"].includes(b?.status) || b.digest!==digest || b.evidence!==stamp(b)) return;
  return findBalanceContrast(compiler,file,digest);
}

export async function findBalanceContrast(compiler,file,digest) {
  const gaps=new Set(),rows=[],explored={paths:0,stores:0};
  const report={digest,explored,rows,limits,
    scope:"Two fresh SQLite runs, fixed clocks and synthetic replies. Compare seven tables after the first reply, the next caller and the final reply.",
    boundary:"External records may retain the first answer. A replacement can be intentional."};
  try {
    const plan=inductionPlan(compiler,file,digest);
    requireThat(!plan.gaps.length,"Incomplete decision terms");
    const jobs=paths(plan);
    let p,fresh,header;
    for (const job of jobs) {
      if (explored.paths>=limits.paths) {gaps.add("paths");break;}
      if (!p) {
        requireThat(10*plan.smt.length<=limits.bytes,"Large paired path");
        p=await enforcedProgram(compiler,file);
        requireThat(p.info.digest===digest && !p.machine.local && !p.machine.keyedReplies?.size,"Different build or local work");
        fresh=await enforcedProgram(compiler,file,p);
        header=Array.from({length:10},(_,i)=>rename(plan.smt,i)).join("");
      }
      explored.paths++;
      const values=suggest(plan,job,header);
      if (!values) continue;
      const a=trace(p,job,values,false,gaps),b=trace(p,job,values,true,gaps);
      if (!a || !b) continue;
      const left=await run(fresh,a),right=await run(fresh,b);
      explored.stores+=2;
      const result=compare(left,right,job.field);
      if (result) {
        rows.push({field:job.field,left,right,result});
        break;
      }
    }
    if (!explored.paths) return;
    Object.assign(report,{status:rows.length?"sampled":"open",gaps:[...gaps]});
    return {...report,evidence:stamp(report)};
  } catch (err) {
    return {status:err instanceof RequestMismatch || err instanceof CoverageError?"disagreement":"unverified",
      error:err.message.slice(0,180)};
  }
}

export function checkedBalanceContrast(report,digest) {
  try {
    if (!digest || report?.digest!==digest || report.status!=="sampled" || report.evidence!==stamp(report) ||
      report.rows.length!==1 || report.explored.stores<2) return;
    const [row]=report.rows;
    if (row.result && same(compare(row.left,row.right,row.field),row.result)) return row;
  } catch {return;}
}
