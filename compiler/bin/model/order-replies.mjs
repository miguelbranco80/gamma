// Symbolic results alone never supply an order difference. Execute both
// schedules with the ordinary build, fresh stores and original attempts.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ContractError } from "../../../runtime/src/index.ts";
import { advance } from "./decision-model.mjs";
import { delta } from "./compare.mjs";
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { replyOutcomes } from "./reply-outcomes.mjs";
import { orderFormula } from "./order-formula.mjs";
import { requestOrders } from "./order-requests.mjs";
import { inputsFor, valid, fault } from "./source-inputs.mjs";
import { rename, solve } from "./source-prefix.mjs";
import { model } from "./solver-values.mjs";

const bounds = { bytes:8<<20, groups:8, routes:256, variables:96, executions:24, decisions:256, elapsedMs:30*86400000 };
const expected = ["sat","unsat","sat","unsat","unsat"];
const test = s => "(push 1)\n(assert "+s+")\n(check-sat)\n(pop 1)\n";
const ordinary = e=>e.attemptId && !/::(TimedOut|Expired|UncertainCrash)$/.test(e.kind);

function seeds(plan,p,scripts,gaps) {
  const trials = new Map();
  function add(seed) {
    const key = JSON.stringify([seed.state,...seed.pair.map(s=>s.event.kind)]);
    if (trials.has(key)) return;
    if (trials.size>=bounds.groups) { gaps.add("reply pairs"); return; }
    trials.set(key,seed);
  }
  // Include declared results even when the sampler ran out of choices.
  const init = plan.handlers.filter(h=>h.from===null);
  const r = init[0]?.routes[0];
  if (init.length===1 && init[0].routes.length===1 && r.sends.length===2 &&
      r.sends.every(s=>s.when==="true" && s.kind!=="local")) {
    const [left,right] = r.sends.map((s,i)=>Object.keys(p.layout.operations[s.operation].replies)
      .map(tag=>({kind:s.operation+"::"+tag,attemptId:i+1})).filter(ordinary));
    outer: for (const a of left) for (const b of right) {
      if (trials.size>=bounds.groups) { gaps.add("reply pairs"); break outer; }
      add({state:r.to,path:[{}],pair:[{event:a},{event:b}]});
    }
  }
  for (const s of scripts) if (s.pair.every(t=>ordinary(t.event)) && s.frame.pending.length===2 &&
      !s.frame.waiting && !s.frame.deferred.length) add(s);
  return [...trials.values()];
}

function assignment(head,q,goal,run=script=>solve(script,bounds)) {
  const base = head+"(assert "+goal+")\n(assert "+q.clock+")\n";
  const tests = q.prefer ? [q.prefer,q.instant,"true"] : [q.instant,"true"];
  const sat = run(base+tests.map(test).join("")).split("\n");
  const pref = tests.find((_,i)=>sat[i]==="sat");
  if (!pref) return;
  // Keep the incremental context used for the feasibility checks.
  // In particular, retrieving a nonlinear endpoint can otherwise time out.
  const script = base+"(push 1)\n(assert "+pref+")\n(check-sat)\n(get-value ("+
    q.variables.map(v=>v.id).join(" ")+"))\n(pop 1)\n";
  const text = run(script);
  requireThat(text.startsWith("sat\n"),"Missing order assignment");
  const values = model(q,text.slice(4));
  const fields = i=>Object.fromEntries(Object.entries(values).filter(([k])=>k.startsWith(i+":"))
    .map(([k,v])=>[k.slice(k.indexOf(":")+1),v]));
  return {fields,digest:hash(script)};
}

class Mismatch extends Error {}
function check(ok) {
  if (!ok) throw new Mismatch("Generated order, stored request and adapter call must agree");
}

// Check the full request, not only the operation and reply tag. The
// same mutated adapter claim in both runs must not count as evidence.
function inspect(frame,pair,expected,run,actual,retired,cancelled) {
  const db = run.store.db;
  const get = db.prepare(`SELECT kind,claim_gen AS claimGen,payload_json AS body,readonly,status,
    timeout_ms AS timeoutMs,safe_until_ms AS safeUntilMs FROM outbox WHERE instance_id='sample' AND attempt_id=?`);
  check(same(actual.common.state,frame.state) && same(run.state(),expected.state));
  for (const {event} of pair) {
    const id = event.attemptId, cmd = frame.pending.find(c=>c.attemptId===id);
    const row = get.get(id), calls = actual.common.calls.filter(c=>c.attemptId===id);
    const matches = c=>c?.kind===cmd.kind && c.claimGen===event.claimGen && c.timeoutMs===cmd.timeoutMs &&
      c.safeUntilMs===(cmd.safeUntilMs??null) && c.readonly===cmd.readonly && same(c.payload,cmd.payload);
    check(row?.status===(id===retired ? "Cancelled" : "Settled") && [0,1].includes(row.readonly) &&
      matches({...row,readonly:!!row.readonly,payload:JSON.parse(row.body)}) &&
      calls.length===1 && calls[0].instanceId==="sample" && matches(calls[0]));
  }
  if (cancelled) {
    // A queued request has no simulated adapter call yet. Inspect its
    // durable row, including all metadata, against the generated command.
    check(actual.common.calls.length===2 && !actual.calls.length);
    const issued = [...cancelled,...expected.pending];
    check(db.prepare("SELECT COUNT(*) AS n FROM outbox").get().n===2+issued.length);
    actual.issued = [];
    for (const cmd of issued) {
      const row = get.get(cmd.attemptId);
      check(row?.status===(cancelled.includes(cmd) ? "Cancelled" : "Pending") &&
        row.claimGen===0 && row.kind===cmd.kind &&
        row.readonly===Number(cmd.readonly) && row.timeoutMs===cmd.timeoutMs &&
        row.safeUntilMs===(cmd.safeUntilMs??null) && same(JSON.parse(row.body),cmd.payload));
      actual.issued.push({attemptId:cmd.attemptId,kind:row.kind,status:row.status,
        payload:JSON.parse(row.body),readonly:!!row.readonly,timeoutMs:row.timeoutMs,safeUntilMs:row.safeUntilMs});
    }
  }
  if (actual.outcome.done) check(!actual.outcome.requests.length &&
    !run.store.findDueTimers("sample",Number.MAX_SAFE_INTEGER).length &&
    !db.prepare("SELECT 1 FROM deferred_inbox LIMIT 1").get());
}

async function attempt(p,seed,q,choice,replay,stats,gaps,proof,requests=false) {
  function decide(frame,input) {
    if (stats.decisions>=bounds.decisions || !valid(p,input)) return;
    stats.decisions++;
    try { return advance(p,frame,input).frame; }
    catch (e) {
      if (!(e instanceof ContractError || fault(e))) throw e;
      gaps.add(e.name);
    }
  }
  const starts = q.launch ? inputsFor(p,{fields:choice.fields(0)},undefined,gaps) : [null];
  for (const init of starts) {
    const frame = init ? decide(undefined,init) : seed.frame;
    if (!frame || frame.state.tag!==seed.state || frame.pending.length!==2 || frame.waiting || frame.deferred.length) continue;
    const [a,b] = seed.pair.map(({event},i)=>inputsFor(p,{event:event.kind,fields:choice.fields(i?3:1)},frame,gaps)
      .filter(s=>s.event.attemptId===event.attemptId && valid(p,s)));
    for (const x of a) for (const y of b) {
      if (x.atMs!==y.atMs || stats.decisions>=bounds.decisions || stats.executions+2>bounds.executions) return;
      const retired = [], cancelled = [[],[]];
      const ends = [[x,y],[y,x]].map(([one,two],i)=>{
        const middle = decide(frame,one);
        if (!middle || middle.deferred.length || middle.waiting) return;
        if (!middle.pending.some(c=>c.attemptId===two.event.attemptId)) {
          if (!requests) return;
          retired[i] = two.event.attemptId;
          return middle;
        }
        const end = decide(middle,two);
        if (requests && end) cancelled[i] = middle.pending.filter(c=>c.attemptId!==two.event.attemptId &&
          !end.pending.some(next=>next.attemptId===c.attemptId));
        return end;
      });
      if (ends.some(e=>!e || e.waiting || e.deferred.length)) continue;
      const pair = [x,y], path = init ? [init] : seed.path;
      const candidate = {state:seed.state,pair,path,source:"replyOrder"};
      const results = [];
      try {
        for (const i of [0,1]) {
          stats.executions++;
          results.push(await replay(p,{...candidate,inspect:(run,actual)=>
            inspect(frame,pair,ends[i],run,actual,retired[i],requests && cancelled[i])},!!i));
        }
      } catch (e) {
        if (e instanceof Mismatch) throw e;
        gaps.add("unconfirmed pair"); continue;
      }
      const [left,right] = results;
      check(same(left.common,right.common));
      if (!results.every((r,i)=>r.steps.length===2 && r.steps.every((s,j)=>
        j===1 && retired[i] ? s.status==="retired" && s.event.attemptId===retired[i] && !s.committed.length :
          s.status==="handled" && s.committed.length===1 && s.committed[0].atMs===x.atMs))) continue;
      stats.compared++;
      if (requests) {
        const change = delta(left.outcome.requests,right.outcome.requests,"requests");
        if (proof) check(!change && results.every(r=>!r.outcome.emits.length));
        if (change || (proof!==false && left.outcome.requests.length)) return {candidate,left,right,change};
        continue;
      }
      const change = delta(left.outcome,right.outcome);
      if (proof) check(!change && same(ends[0].state,ends[1].state) && results.every(r=>r.outcome.done &&
        r.common.calls.length===2 && !r.common.timers.length && !r.calls.length && !r.outcome.emits.length));
      if (change || proof) return {candidate,left,right,change,state:ends[0].state};
      if (!same(ends[0].state,ends[1].state)) return {hidden:true};
    }
  }
}

export async function orderReplies(compiler,file,p,scripts,replay,report,record,out) {
  const gaps = new Set(), checks = [];
  const explored = {decisions:0,executions:0,compared:0,different:0};
  const result = {status:"unverified",bounds,explored,checks,
    scope:"A proof covers only the named two ordinary launch replies. Same start, same answer on each attempt, same instant, no other step, both orders commit. Compare complete terminal state after both replies.",
    limits:"No claim about timeouts, intermediate observations, other answer kinds, failures, deliveries or intended results. The scalar translation and Z3 are trusted."};
  try {
    const plan = inductionPlan(compiler,file,p.info.digest);
    const pairs = seeds(plan,p,scripts,gaps);
    requireThat(plan.smt.length*5<=bounds.bytes,"Reply order header too large");
    const head = [0,1,2,3,4].map(i=>rename(plan.smt,i)).join("");
    const requests = await requestOrders({plan,p,bounds,head,out,report,record,contradiction:e=>e instanceof Mismatch,
      tryGoal:async(seed,q,proved,stats,extra,goal,run)=>{
        const values = assignment(head,q,goal ?? (proved?q.possible:q.different),run);
        const hit = values && await attempt(p,seed,q,values,replay,stats,extra,proved,true);
        return hit && {...hit,digest:values.digest};
      }});
    if (requests) result.requests = requests;
    if (!pairs.length && !requests) return;
    let script = head;
    const jobs = [];
    for (const seed of pairs) {
      const row = {state:seed.state,events:seed.pair.map(s=>s.event.kind),status:"open"};
      checks.push(row);
      try {
        const q = orderFormula(plan,p,seed,bounds);
        const text = q.questions.map(test).join("");
        requireThat(script.length+text.length<=bounds.bytes,"Reply order budget");
        row.launch = q.launch;
        row.check = jobs.length*expected.length;
        jobs.push({seed,row,q});
        script += text;
      } catch (e) { row.reason = e.message.slice(0,180); }
    }
    if (!jobs.length) return {...result,status:"open",gaps:[...gaps]};
    const answers = solve(script,bounds).split("\n");
    requireThat(answers.length===jobs.length*expected.length && answers.every(v=>["sat","unsat","unknown"].includes(v)),
      "Incomplete reply order checks");
    result.proof = {digest:hash(script),expected:answers,
      questions:["feasible start","first answer hazard","both orders","uncovered result or calculation","different state or field"]};
    if (out) {
      result.proof.file = "reply-orders.smt2";
      writeFileSync(join(out,result.proof.file),script,{flag:"wx"});
    }
    for (const {seed,row,q} of jobs) {
      const replies = answers.slice(row.check,row.check+expected.length);
      const proof = !q.restricted && same(replies,expected);
      if (!proof && replies[4]!=="sat") {
        row.reason = q.restricted ? "Outside the launch proof" :
          replies[1]==="sat" ? "The sibling may not survive the first answer" :
          replies[3]==="sat" ? "Some outcome or expression is not covered" : "Inconclusive source checks";
        continue;
      }
      if (proof) check(!report.differences.some(d=>d.state===row.state && d.path.length===1 && !d.followup &&
        same(row.events,d.before.map(s=>s.event.kind))));
      const values = assignment(head,q,proof?q.possible:q.different);
      const hit = values && await attempt(p,seed,q,values,replay,explored,gaps,proof);
      if (!hit || hit.hidden) {
        row.reason = hit?.hidden ? "Different internal states, identical public observations" : "No confirming pair in SQLite";
        continue;
      }
      row.queryDigest = values.digest;
      row.example = {path:hit.candidate.path,pair:hit.candidate.pair,calls:hit.left.common.calls};
      if (hit.change) {
        explored.different++;
        row.status = "different";
        row.change = hit.change;
        record(hit.candidate,hit.left,hit.right,hit.change);
      } else row.status = "proved";
    }
    // Independent budget. Only attempt value rules after the two-order
    // theorem already holds and both original attempts were replayed.
    const job = jobs.find(({row,q})=>row.status==="proved" && q.readings);
    if (job) {
      const {row,seed,q} = job;
      result.outcomes = await replyOutcomes({q,head,bounds,row,out,parent:result.proof.digest,
        tryGoal:async (goal,stats,extra,prefer)=>{
          const values = assignment(head,{...q,prefer},goal);
          if (values) return attempt(p,seed,q,values,replay,stats,extra,true);
        },
        contradiction:e=>e instanceof Mismatch});
    }
    result.status = "checked";
  } catch (e) {
    result.error = e.message.slice(0,220);
    for (const row of [...checks,...result.requests?.checks ?? []]) if (row.status==="proved") row.status = "open";
    delete result.requests?.ranges;
  }
  if (explored.executions>=bounds.executions || explored.decisions>=bounds.decisions) gaps.add("execution budget");
  return {...result,gaps:[...gaps]};
}
