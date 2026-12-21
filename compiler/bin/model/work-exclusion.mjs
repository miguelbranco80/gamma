// A structural invariant for gaps in liveWork. The existing closure
// checker accepts alternatives that its discovery pass may miss. A
// timer's delivery can also have a proved lower bound from saved data.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {ContractError,sameValue} from "../../../runtime/src/index.ts";
import {callerTable} from "./caller-actions.mjs";
import {enforcedProgram} from "./compare-rules.mjs";
import {CoverageError} from "./decision-coverage.mjs";
import {starts} from "./decision-model.mjs";
import {checkEarly as check,decideEarly,replayEarly} from "./early-input-run.mjs";
import {and,or} from "./induction-logic.mjs";
import {inductionPlan} from "./induction.mjs";
import {observed} from "./invariant-samples.mjs";
import {workQuery,liveCertificate,liveWork,missingWork} from "./live-work.mjs";
import {hash,requireThat,same} from "./load.mjs";
import {RequestMismatch} from "./replay-commands.mjs";
import {fault} from "./source-inputs.mjs";
import {solve} from "./source-prefix.mjs";
import {batchQuestion} from "./work-batches.mjs";

const seal=({evidence,...r})=>hash(JSON.stringify(r));
class WorkCounterexample extends Error {}
const limits={bytes:16<<20};
const query=x=>"(push 1)\n(assert "+x+")\n(check-sat)\n(pop 1)\n";

// A fresh entry arms now + delay. A stay keeps that generation, except
// when the current firing has consumed it. A replayed older firing would
// not satisfy this reasoning. callerTable rejects all deferred inputs.
function deadlines(plan,p) {
  const checks=[];
  for (const {state,event,delayMs} of plan.entryTimers) {
    const m=p.machine, source=m.source.states[state];
    if (!Object.hasOwn(source.on,event)) continue;
    requireThat(source.timer===event && m.inputs.timers.has(event) && !m.inputs.events.has(event) &&
      Number.isSafeInteger(delayMs) && delayMs>=0,"Unsupported timer declaration");
    const {shape}=plan.states.find(s=>s.tag===state);
    for (const [key,type] of Object.entries(shape)) if (type==="Instant") {
      const bad=[], routes=[];
      for (const h of plan.handlers) for (const r of h.routes) {
        if (r.to!==state || !r.entered && h.event===event) continue;
        const before=r.entered?"(+ "+h.vars.now+" "+delayMs+")":h.vars[key], next=r.updates[key];
        // Check every entry, every decision time and every retaining
        // stay without assuming the very deadline bound under test.
        bad.push(and([h.domain,r.when,before && next?"(> "+next+" "+before+")":"true"]));
        routes.push({from:h.from,event:h.event,line:r.line,entered:r.entered});
      }
      checks.push({clock:{state,event,delayMs,key,routes},bad:or(bad)});
      requireThat(checks.length<=32,"Too many deadline comparisons");
    }
  }
  return checks;
}

function waits(table,rows) {
  return [...new Set(rows.filter(r=>!r.live.length).map(r=>r.tag))].map(state=>{
    const callers=table.rows.filter(r=>r.state===state && r.kind!=="ignore").map(r=>r.event);
    requireThat(callers.length,"Empty profile without a caller in "+state);
    return {state,callers};
  });
}

// Regenerate all obligations, independent of the original guesses.
// Neither an empty profile nor a fabricated deadline can remove a gap.
export function workCertificate(p,plan,{rows,clocks,callers,batches,coverage}) {
  const table=callerTable(plan,p);
  requireThat(same(callers,waits(table,rows)),"Changed caller inventory");
  requireThat(coverage===undefined || coverage===(callers.length?"caller":"active"),"Changed coverage");
  if (batches) {
    const r=batchQuestion(p,plan);
    requireThat(r && !clocks.length && same(r.rows,rows) && same(r.batches,batches),"Changed batch proof");
    return certifyCover(r.script,r.batches.length);
  }
  const checks=deadlines(plan,p);
  const init=plan.handlers.find(h=>h.from===null);
  const premises=new Map();
  let script="; Fresh structural work · "+plan.digest+"\n"+plan.smt+
    query(and([init.domain,or(init.routes.map(r=>r.when))]));
  for (const clock of clocks) {
    const entry=checks.find(c=>same(clock,c.clock));
    requireThat(entry,"Missing deadline check");
    const {state,event,key}=clock;
    script+="; "+state+" · "+event+" · "+key+" exceeds the due time?\n"+query(entry.bad);
    const h=plan.handlers.find(h=>h.from===state && h.event===event);
    requireThat(h?.vars[key] && h.vars.now,"Missing firing clock");
    if (!premises.has(h)) premises.set(h,[]);
    premises.get(h).push("(>= "+h.vars.now+" "+h.vars[key]+")");
  }
  // The final query has its own header. It has no access to assertions
  // from the deadline checks, only the justified firing conditions.
  script+="(reset)\n; Can any fresh start or handler violate the work invariant?\n"+
    workQuery(p,plan,rows,premises);
  return certifyCover(script,clocks.length+1);
}

function certifyCover(script,checks) {
  const expected=["sat",...Array(checks).fill("unsat")];
  const results=solve(script,limits).split("\n");
  if (results.length===expected.length && results[0]==="sat" &&
      results.every(r=>r==="sat" || r==="unsat") && results.slice(1).includes("sat"))
    throw new WorkCounterexample("Live work is not preserved");
  requireThat(same(results,expected),"Incomplete work certificate");
  return {script,expected};
}

function* guesses(plan,p,table,rows,clocks) {
  const attempts=rows.filter(r=>r.live.length);
  const alternatives=[], waiting=[];
  for (const row of rows) if (!row.live.length) {
    const tag=row.tag, state=p.machine.source.states[tag];
    if (table.rows.some(r=>r.state===tag && r.kind!=="ignore")) waiting.push(row);
    const names=new Set();
    for (const h of plan.handlers) for (const r of h.routes) if (r.to===tag)
      for (const s of r.sends) names.add(s.operation);
    for (const name of names) {
      const replies=Object.keys(p.layout.operations[name].replies);
      if (replies.length && replies.every(r=>Object.hasOwn(state.on,name+"::"+r)))
        alternatives.push({...row,live:[name]});
    }
  }
  for (const extras of [[],waiting]) {
    const keep=[...attempts,...extras];
    const sets=[keep];
    if (alternatives.length && keep.length+alternatives.length<=512) sets.push([...keep,...alternatives]);
    for (const candidate of sets) {
      // An impossible firing could have contributed a stale profile
      // with just a request. Try keeping the alarm on every visit.
      const armed=candidate.filter(r=>clocks.every(c=>r.tag!==c.state || r.live.includes("after "+c.event)));
      if (armed.length!==candidate.length) yield armed;
      yield candidate;
    }
    if (!waiting.length) break;
  }
}

// An independent check on a real SQLite checkpoint. No reliance on
// wake() alone, which also returns Blocked during a live adapter call.
export function auditStoredWork(report,db,id) {
  check(report?.status==="proved","Missing work proof");
  const row=db.prepare("SELECT * FROM envelopes JOIN machine_owners ON id=instance_id WHERE id=?").get(id);
  check(row?.machine_name===report.machine && row.schema_ver===report.version,"Wrong instance");
  const state=JSON.parse(row.state_json), done=report.terminal.includes(state.tag);
  check(row.is_terminal===Number(done),"Different terminal status");
  if (done) return;
  const timers=db.prepare("SELECT name,due_at_ms AS due FROM timers WHERE instance_id=? AND status='Active'").all(id);
  const pending=db.prepare("SELECT kind FROM outbox WHERE instance_id=? AND status IN ('Pending','Dispatched')").all(id);
  const frame={state,pending,timers};
  check(!missingWork(report,{frame,observation:{done}},{}),"No certified work profile matches SQLite");
  for (const c of report.clocks) if (state.tag===c.state)
    for (const t of timers) check(t.name===c.event && observed({saved:state.value},c.key)<=t.due,
      "Saved clock exceeds actual deadline");
  return {state,timers,pending};
}

async function witness(compiler,file,p,report) {
  const fresh=await enforcedProgram(compiler,file,p);
  for (const input of starts([p],{arguments:16})) {
    let step;
    try { step=decideEarly(p,undefined,input); }
    catch (e) { if (fault(e) || e instanceof ContractError) continue; throw e; }
    if (!step || step.observation.done) continue;
    let actual;
    await replayEarly(fresh,[step],undefined,{onCommit:db=>{actual=auditStoredWork(report,db,"sample");}});
    check(sameValue(actual?.state,step.frame.state),"Different initial state in SQLite");
    return {input,...actual};
  }
}

function proposal(p,plan,base) {
  const table=callerTable(plan,p);
  // A model counterexample skips the usual execution audit completely.
  // Retain its ordinary inventory if it already suffices on this build.
  if (base.coverage!=="open") {
    const claim={rows:base.rows,clocks:[],callers:waits(table,base.rows)};
    return {...claim,...workCertificate(p,plan,claim)};
  }
  // Distinguish individual slots before choosing a vocabulary. This
  // fragment has only entry and retirement. Never retry a failed proof
  // through a different checker.
  const group=batchQuestion(p,plan);
  if (group?.batches.some(b=>b.slots.length>1)) {
    const claim={rows:group.rows,batches:group.batches,clocks:[],callers:[]};
    try { return {...claim,...workCertificate(p,plan,claim)}; }
    catch (e) { if (e instanceof WorkCounterexample) return; throw e; }
  }
  const tests=deadlines(plan,p);
  const answers=tests.length?solve(plan.smt+tests.map(t=>query(t.bad)).join(""),limits).split("\n"):[];
  const clocks=tests.flatMap((t,i)=>answers[i]==="unsat"?[t.clock]:[]);
  for (const rows of guesses(plan,p,table,base.rows,clocks)) {
    const claim={rows,clocks,callers:waits(table,rows)};
    try { return {...claim,...workCertificate(p,plan,claim)}; }
    catch (e) { if (!(e instanceof WorkCounterexample)) throw e; }
  }
}

export async function workExclusion(compiler,file,digest,out,previous) {
  try {
    const p=await enforcedProgram(compiler,file), plan=inductionPlan(compiler,file,digest);
    const base=previous??liveWork(compiler,p);
    requireThat(digest && base.digest===digest && base.status==="proved","Missing live-work analysis");
    check(hash(liveCertificate(p,plan,base.rows))===base.proof?.digest && same(base.proof.expected,["unsat"]),
      "Changed live-work certificate");
    const empty=base.rows.filter(r=>!r.live.length);
    const coverage=!empty.length?"active":empty.every(r=>plan.callers.some(k=>
      p.machine.inputs.events.has(k) && !p.machine.inputs.timers.has(k) &&
      Object.hasOwn(p.machine.source.states[r.tag].on,k) &&
      plan.handlers.some(h=>h.from===r.tag && h.event===k)))?"caller":"open";
    check(coverage===base.coverage,"Changed live-work coverage");
    if (previous && coverage!=="open") return {status:"existing",digest,coverage};
    const result=proposal(p,plan,base);
    if (!result) return {status:"open",digest,reason:"No inductive cover of the empty work profiles"};
    const {script,expected,...claim}=result, proof={digest:hash(script),expected};
    const report={status:"proved",digest,machine:p.machine.name,version:p.machine.version,
      terminal:[...p.machine.terminalTags],coverage:claim.callers.length?"caller":"active",...claim,proof,
      method:coverage!=="open"?"liveWork":claim.batches?"batches":"profiles",
      scope:"After each successful decision from a fresh start, every unfinished instance has an active timer or an outstanding request"+
        (claim.callers.length?", or its state declares a listed caller handler":"")+
        ". The timer and every legal answer to a counted request have handlers.",
      limits:"Same build and intact store. Trusts the source projection, Z3 and transactional runtime. No migration, peers or deferred replay. A caller may have no acceptable input. Rejection can leave work outstanding forever. No promise of firing, handoff, retry or completion."};
    report.example=await witness(compiler,file,p,report);
    if (!report.example) return {status:"open",digest,reason:"No unfinished guarded start reproduced"};
    if (out) {
      proof.file="work-exclusion.smt2";
      writeFileSync(join(out,proof.file),script,{flag:"wx"});
    }
    return {...report,evidence:seal(report)};
  } catch (e) {
    return {status:e instanceof RequestMismatch || e instanceof CoverageError?"disagreement":"unverified",
      digest,error:e.message.slice(0,190)};
  }
}

export function checkedWorkExclusion(r,digest) {
  if (digest && r?.digest===digest && r.status==="proved" && r.evidence===seal(r) && r.example?.state &&
      r.proof?.digest && same(r.proof.expected,["sat",...Array(r.batches?.length??r.clocks.length+1).fill("unsat")])) return r;
}

export function workExclusionLines(e,short=false) {
  const work=checkedWorkExclusion(e.workExclusion,e.currentInduction?.digest);
  if (!work) return [];
  const lines=[work.coverage==="active" ?
    "Every unfinished fresh commit leaves a timer or request with a handler. Its delivery can still fail." :
    "Every unfinished fresh commit leaves work or a caller handler. That handler may reject every input."];
  if (short) return lines;
  for (const b of work.batches??[]) {
    const names=b.slots.map(q=>q.operation).join(", ");
    lines.push("  "+b.state+" entered at L"+b.line+" · "+names+".");
    lines.push("    No order of replies can empty the batch while staying in this state.");
  }
  for (const c of work.clocks)
    lines.push("  "+c.state+" · "+c.key+" cannot exceed the due time of active "+c.event+".");
  for (const c of work.callers)
    lines.push("  "+c.state+" may need caller input · "+c.callers.join(", ")+".");
  lines.push("  Assumes this version since creation. Delivery, acceptance and completion are separate questions.");
  return lines;
}
