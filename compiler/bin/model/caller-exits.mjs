// A caller handler can exist without any sequence of calls able to
// revive a particular idle instance. Search only proposes a checkpoint.
// Require a guarded SQLite run there and closure under every future call.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { boundaryLimits, idleBoundaries } from "./caller-boundaries.mjs";
import { classIncludes, classText, widenWait } from "./caller-classes.mjs";
import { callerComplement,otherwiseText } from "./caller-complement.mjs";
import { callerCycle,cycleLines,cycleMatches } from "./caller-cycles.mjs";
import { fields,movingWait,relates,relationLines,relations,relationTerm } from "./caller-relations.mjs";
import { substitutions } from "./compare-probe.mjs";
import { enforcedProgram } from "./compare-rules.mjs";
import { CoverageError } from "./decision-coverage.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { and, or } from "./induction-logic.mjs";
import { inductionPlan } from "./induction.mjs";
import { observed } from "./invariant-samples.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { checkCommands, RequestMismatch } from "./replay-commands.mjs";
import { timerExit,timerExitLines } from "./timer-exits.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { solve } from "./source-prefix.mjs";

const limits = { tags:8, edges:64, samples:12, histories:2, flags:8, steps:16, runs:24, bytes:4<<20, fields:24, rounds:5, ms:5000 };
const idle = frame => frame && !frame.pending.length && !frame.timers.length && !frame.waiting && !frame.deferred.length;
const test = term => "(push 1)\n(assert "+term+")\n(check-sat)\n(pop 1)\n";
const holds = (term,f) => term ? "("+(f.equal ? "=" : "distinct")+" "+term+" "+f.term+")" : "false";
const number = n => n<0 ? "(- "+(-n)+")" : String(n);

// Propose facts true at this checkpoint. A counter may change
// forever while never taking the one value that lets the caller out.
// Only literal strings have fixed names in the scalar projection.
function fixed(plan,snapshot,context,state) {
  const fields = [], alternatives = [];
  const literals = [...new Set(plan.constants.filter(Number.isSafeInteger))].slice(0,8);
  for (const [key,type] of Object.entries({...plan.context,...snapshot.shape})) {
    const value = observed({start:context,saved:state.value},key);
    const save = (v,term) => (value===v ? fields : alternatives).push({key,equal:value===v,value:v,term});
    if (type==="String" && typeof value==="string") {
      const code = plan.strings.indexOf(value);
      if (code>=0) save(value,String(code));
      else for (const [i,s] of plan.strings.slice(0,8).entries()) save(s,String(i));
    } else if (type==="Bool" && typeof value==="boolean") save(value,String(value));
    else if (Number.isSafeInteger(value)) {
      save(value,number(value));
      if (!key.startsWith("start.")) for (const v of literals) if (v!==value) save(v,number(v));
    }
  }
  return [...fields,...alternatives].slice(0,limits.fields);
}

function checked(plan,p,tag) {
  const state = p.machine.source.states[tag];
  const snapshot = plan.states.find(s=>s.tag===tag);
  requireThat(snapshot && !snapshot.terminal && !p.machine.terminalTags.has(tag),"Missing active state");
  const events = [...p.machine.inputs.events];
  requireThat(same(new Set(plan.callers),new Set(events)) && events.every(e=>!state.defer.includes(e)),
    "Caller set differs or a caller can be deferred");
  const callers = events.filter(e=>Object.hasOwn(state.on,e));
  const handlers = plan.handlers.filter(h=>h.from===tag && events.includes(h.event));
  requireThat(handlers.length && handlers.every(h=>h.routes.length) &&
    same(handlers.map(h=>h.event).sort(),callers.sort()),"Missing caller handler");
  const timer = plan.timers.find(t=>t.state===tag);
  requireThat(timer?.event===state.timer,"Timer coverage differs");
  return {snapshot,handlers,timer,callers};
}

// Ignored calls preserve the idle checkpoint. Failed steps roll back.
// All other caller routes must preserve the proposed region, including
// those which the sample search never took.
function questions({handlers,timer,snapshot},facts,check=holds,group) {
  const changes = facts.map(()=>[]), active = [], exits = [];
  let size = 0;
  for (const h of handlers) {
    const pre = and([h.domain,h.valid,...facts.map(f=>{
      if (f.a) return relationTerm(f,h.vars,h.vars);
      requireThat(Object.hasOwn(h.vars,f.key),"Missing input field");
      return check(h.vars[f.key],f);
    })]);
    active.push(and([pre,or(h.routes.map(r=>r.when))]));
    for (const r of h.routes) {
      const step = and([pre,r.when]);
      size += step.length*(1+r.sends.length+facts.length);
      requireThat(size<=limits.bytes,"Caller wait query too large");
      if ((group ? !group.has(r.to) : r.to!==snapshot.tag) || (timer && r.entered)) {
        exits.push(step);
        continue;
      }
      for (const s of r.sends) exits.push(and([step,s.when]));
      for (const [i,f] of facts.entries()) if (!f.key?.startsWith("start.")) {
        const kept=f.a?relationTerm(f,r.updates,h.vars):check(r.updates[f.key],f);
        changes[i].push(and([step,"(not "+kept+")"]));
      }
    }
  }
  return {active,violations:[or(exits),...changes.map(or)]};
}

function checks(plan,p,state,until) {
  requireThat(p.info.digest===plan.digest && !p.machine.local,"Different build or a local participant");
  requireThat(plan.smt.length<=limits.bytes,"Caller wait header too large");
  const model = checked(plan,p,state.tag);
  function ask(terms,header="") {
    requireThat(performance.now()<until,"Caller wait budget reached");
    const script = header+plan.smt+terms.map(test).join("");
    const answers = solve(script,limits,2500).split("\n");
    requireThat(answers.length===terms.length && answers.every(x=>x==="sat" || x==="unsat"),
      "Incomplete caller wait check");
    return {script,answers};
  }
  return {...model,ask,until,bytes:limits.bytes-plan.smt.length,questions:(facts,check,group)=>questions(model,facts,check,group)};
}

// Drop guesses a caller can change, then try again with fewer facts.
// Rerun the final proof from scratch with the smallest simple explanation
// found. A SAT question per handler guards against a contradictory premise.
export function callerClosure(plan,p,{context,state},until=Infinity) {
  const model = checks(plan,p,state,until), {ask} = model;
  let facts = fixed(plan,model.snapshot,context,state);
  for (let round=0; round<limits.rounds; round++) {
    const {answers:[exit,...changed]} = ask(questions(model,facts).violations);
    if (exit==="sat") return;
    if (changed.includes("sat")) {
      facts = facts.filter((_,i)=>changed[i]==="unsat");
      continue;
    }
    // Equality makes the weaker exclusions on that value redundant.
    facts = facts.filter(f=>f.equal || !facts.some(g=>g.equal && g.key===f.key));
    if (facts.length) {
      const trials = [[],...facts.slice(0,8).map(f=>[f])];
      const q = ask(trials.map(fs=>or(questions(model,fs).violations)));
      facts = trials[q.answers.indexOf("unsat")] ?? facts;
    }
    const {active,violations} = questions(model,facts);
    const {script,answers} = ask([...active,or(violations)],
      "; One assignment per caller handler, then any exit, new work or broken premise.\n");
    if (answers.at(-1)!=="unsat" || answers.slice(0,-1).includes("unsat")) return;
    return {script,callers:model.callers,facts:facts.map(({key,value,equal})=>({key,value,equal})),
      proof:{digest:hash(script),expected:answers}};
  }
}

function includes(facts,{context,state}) {
  return facts.every(f=>{
    const v = observed({start:context,saved:state.value},f.key);
    return typeof v===typeof f.value && (v===f.value)===f.equal;
  });
}

function stopped(run,frame,rows) {
  const db = run.store.db;
  requireThat(idle(frame) && run.wake().kind==="Blocked" &&
    !rows.some(r=>r.status==="Pending" || r.status==="Dispatched") &&
    !db.prepare("SELECT 1 FROM timers WHERE status='Active'").get() &&
    !db.prepare("SELECT 1 FROM deferred_inbox").get(),"Instance has other work");
}

function agrees(ok,reason) {
  if (!ok) throw new RequestMismatch(reason);
}

// Replay the caller as well as the prefix. A proof is about the idle
// snapshot *before* that input. A successful call supplies a real witness
// that the state and at least one of its handlers can be reached.
async function replay(p,fresh,path,tag,closed,cycle,plan) {
  return scriptedRun(fresh,async run=>{
    let frame, rows, before;
    const issued = [], chain = [];
    for (const [i,raw] of path.entries()) {
      // The sampler can propose an immediate timeout. Use the real
      // claim and deadline, then recheck the resulting stored values.
      let atMs = Math.max(raw.atMs,frame?.now ?? 0);
      if (raw.event?.kind.endsWith("::TimedOut")) {
        const id = raw.event.attemptId;
        const cmd = frame.pending.find(c=>c.attemptId===id);
        requireThat(cmd,"Missing command before timeout");
        const sent = run.calls.find(c=>c.attemptId===id)?.atMs ?? frame.now;
        atMs = sent+cmd.timeoutMs;
        requireThat(Number.isSafeInteger(atMs),"Unsafe timeout date");
      }
      const input = {...raw,atMs};
      // Only the uninterrupted suffix of handled calls at real idle
      // checkpoints can witness a round trip between waiting states.
      if (cycle) {
        const event = input.event?.kind;
        if (idle(frame) && p.machine.inputs.events.has(event) &&
            Object.hasOwn(p.machine.source.states[frame.state.tag].on,event)) {
          stopped(run,frame,rows);
          chain.push(frame.state.tag);
        } else chain.length=0;
      }
      if (i===path.length-1) {
        stopped(run,frame,rows);
        const event = input.event.kind;
        requireThat(frame.state.tag===tag && p.machine.inputs.events.has(event) &&
          Object.hasOwn(p.machine.source.states[tag].on,event),"Not a handled caller");
        before = {state:run.state(),context:run.store.getContext("sample")};
      }
      const next = decision(p,frame,input);
      requireThat(next.frame,"Invalid input");
      await commitStep(run,{input,...next},agrees);
      frame = next.frame;
      rows = checkCommands(run,issued,next);
      agrees(same(run.state(),frame.state) && same(run.store.getContext("sample"),frame.context),
        "Stored state or context differs");
    }
    const n = run.trace.length;
    await run.finish(true);
    requireThat(n===run.trace.length,"A late answer committed");
    const pending = rows.filter(r=>r.status==="Pending" || r.status==="Dispatched").map(c=>c.kind);
    const timers = run.store.db.prepare("SELECT name FROM timers WHERE status='Active' ORDER BY timer_id").all().map(t=>t.name);
    agrees(same(pending,frame.pending.map(c=>c.kind)) && same(timers,frame.timers.map(t=>t.name)),
      "SQLite work differs from proposed result");
    const waiting = frame.state.tag===tag && !pending.length && !timers.length;
    requireThat(waiting===closed,"Caller changed the proposed result");
    if (waiting || cycle) stopped(run,frame,rows);
    const start = chain.lastIndexOf(frame.state.tag);
    const exit = {before,...(start>=0 && {cycle:chain.slice(start)}),trace:run.trace.slice(),calls:run.calls.slice(),
      after:{state:run.state(),pending,timers}};
    if (!closed && !cycle) exit.completion = await timerExit(plan,p,run,exit,frame,issued);
    return exit;
  },{startMs:path[0].atMs});
}

export function callerExits(p,work) {
  if (p.machine.local || work?.status!=="proved" || work.digest!==p.info.digest) return;
  const eligible = work.gaps.filter(g=>g.callers.length);
  if (!eligible.length) return;
  const tags = new Map(eligible.slice(0,limits.tags).map(g=>
    [g.tag,{...g,still:new Map(),leaves:[]}]));
  const skips = new Set(), edges = new Map();
  if (tags.size<eligible.length) skips.add("tags");
  function observe(before,after,path) {
    const row = tags.get(before?.state.tag);
    if (!row || !idle(before) || !row.callers.includes(path.at(-1).event?.kind)) return;
    if (path.length>limits.steps) { skips.add("steps"); return; }
    if (path.some(i=>i.event?.kind.endsWith("::UncertainCrash"))) { skips.add("crash"); return; }
    // Preserve distinct tag changes separately. The first two exits
    // from a state can both be revisions of the very same request.
    if (tags.size>1 && p.machine.terminalTags.size && after.state.tag!==row.tag) {
      const to=after.state.tag, key=JSON.stringify([row.tag,to,before.context]);
      if (!edges.has(key)) {
        if (edges.size<limits.edges) edges.set(key,{tag:row.tag,to,path,before,idle:idle(after) && tags.has(to)});
        else skips.add("edges");
      }
    }
    let paths = row.leaves;
    if (after.state.tag===row.tag && idle(after)) {
      const key = JSON.stringify([before.state,before.context]);
      let candidate = row.still.get(key);
      if (!candidate) {
        if (row.still.size>=limits.samples) { skips.add("samples"); return; }
        candidate = {before,paths:[]};
        row.still.set(key,candidate);
      }
      if (!same(before.state,after.state)) candidate.move ??= {path,after:{state:after.state}};
      paths = candidate.paths;
    }
    if (paths.length<limits.histories) paths.push(path);
  }
  // A wide record can spend the entire value budget before its
  // last flag ever changes. Keep the final caller input fixed. Try
  // toggling one earlier Boolean and require a full replay as usual.
  function otherFlags(probe,row,result) {
    const path = row.leaves[0] ?? row.still.values().next().value?.paths[0];
    if (!path || (row.leaves.length && row.still.size)) return;
    const flips = new Map([[true,[false]],[false,[true]]]);
    for (let i=path.length-2; i>=0; i--) {
      if (path[i].event?.kind.endsWith("::TimedOut")) continue;
      try {
        for (const changed of substitutions([probe],path[i],flips)) {
          if (result.flags>=limits.flags) { skips.add("flags"); return; }
          result.flags++;
          const next = path.with(i,changed);
          let before,frame;
          try {
            for (const input of next) {
              // Flipping a decision can finish the instance before the
              // proposed caller. There is no remaining handler to test.
              if (frame && probe.machine.terminalTags.has(frame.state.tag)) { frame=undefined; break; }
              before = frame;
              frame = decision(probe,before,input).frame;
              if (!frame) break;
            }
          } catch (e) { skips.add(e.name); continue; }
          if (frame && before?.state.tag===row.tag) observe(before,frame,next);
        }
      } catch (e) { skips.add(e.message.slice(0,100)); }
    }
  }
  async function check(compiler,file,out) {
    const result = {status:"sampled",digest:p.info.digest,bounds:{...limits,boundaries:boundaryLimits},examined:0,flags:0,runs:0,rows:[],
      scope:"One fresh instance at a replayed, unfinished wait. An exit changes tag, queues a request or arms a timer. A closed wait admits no such exit under any sequence of caller inputs.",
      limits:"Trusts the checked source projection, generated code, SQLite semantics and Z3. Data and emitted notifications may still change. Prefixes use simulated time and hypothetical replies. Samples do not cover all histories. Upgrades and local peers are outside this check."};
    const until = performance.now()+limits.ms;
    try {
      const plan = inductionPlan(compiler,file,p.info.digest);
      const probe = await enforcedProgram(compiler,file);
      const fresh = await enforcedProgram(compiler,file,probe);
      requireThat(probe.info.digest===p.info.digest,"Source changed before caller replay");
      async function witness(row,paths,closed,cycle) {
        for (const path of paths) {
          if (result.status==="disagreement") return;
          if (result.runs>=limits.runs || performance.now()>=until) { skips.add("budget"); break; }
          result.runs++;
          try { return await replay(probe,fresh,path,row.tag,closed,cycle,plan); }
          catch (e) {
            // Invalid proposals can be skipped. A committed decision
            // disagreeing with the database must fail the whole check.
            if (e instanceof RequestMismatch) {
              result.status="disagreement";
              result.disagreement={check:"caller wait",tag:row.tag,reason:e.message};
              return;
            }
            skips.add(e.message.slice(0,100));
          }
        }
      }
      async function close(row,{before,paths}) {
        result.examined++;
        let candidate = callerClosure(plan,p,before,until);
        if (!candidate) return false;
        const sample = await witness(row,paths,true);
        if (!sample) return false;
        if (!same(sample.before,{state:before.state,context:before.context})) {
          candidate = callerClosure(plan,p,sample.before,until);
          if (!candidate) return false;
        }
        const {script,proof,facts,callers} = candidate;
        if (!includes(facts,sample.before) ||
            !includes(facts,{state:sample.after.state,context:sample.before.context}) ||
            (row.exit && includes(facts,row.exit.before))) {
          result.status="disagreement";
          result.disagreement={check:"caller wait",tag:row.tag,facts,sample,exit:row.exit,
            reason:"A guarded SQLite run contradicted the caller wait proof in "+row.tag};
          result.skipped=[...skips];
          return true;
        }
        if (out) {
          proof.file = "caller-wait-"+result.rows.indexOf(row)+".smt2";
          writeFileSync(join(out,proof.file),script,{flag:"wx"});
        }
        row.closed = {facts,callers,proof,sample};
        return true;
      }
      for (const source of tags.values()) {
        const row = {tag:source.tag};
        result.rows.push(row);
        try {
          otherFlags(probe,source,result);
          if (source.leaves.length) row.exit = await witness(row,source.leaves,false);
          if (row.exit?.completion?.disagreement) {
            result.status = "disagreement";
            result.disagreement = row.exit.completion.disagreement;
            result.skipped = [...skips];
            return result;
          }
          for (const trial of source.still.values()) if (await close(row,trial)) break;
          if (result.status==="disagreement") return result;
        } catch (e) { skips.add(e.message.slice(0,120)); }
      }
      // Spend only the remaining budget on broader explanations. Keep
      // the original proof and SQLite trace even if a search times out.
      function broaden(row,i) {
        try {
          const model = checks(plan,fresh,row.closed.sample.before.state,until);
          const wide = widenWait(plan,fresh.machine,row,model);
          if (!wide) return;
          const {script,...claim} = wide;
          const {sample} = row.closed;
          if (!classIncludes(claim.condition,sample.before) ||
              !classIncludes(claim.condition,{state:sample.after.state,context:sample.before.context}) ||
              (row.exit && classIncludes(claim.condition,row.exit.before))) {
            result.status="disagreement";
            result.disagreement={check:"caller wait class",tag:row.tag,condition:claim.condition,sample,exit:row.exit,
              reason:"A guarded SQLite run contradicted the broader caller wait proof in "+row.tag};
            return;
          }
          if (out) {
            claim.proof.file = "caller-class-"+i+".smt2";
            writeFileSync(join(out,claim.proof.file),script,{flag:"wx"});
          }
          row.closed.wider = claim;
        } catch (e) { skips.add(e.message.slice(0,120)); }
      }
      for (const [i,row] of result.rows.entries()) if (row.closed?.facts.length) {
        broaden(row,i);
        if (result.status==="disagreement") return result;
      }
      // A failed single-field proof can mean the data moves together.
      // Only a replayed idle-to-idle caller move can start this search.
      for (const [i,row] of result.rows.entries()) if (!row.closed) {
        const disproved=new Set();
        for (const {before,move} of tags.get(row.tag).still.values()) {
          if (!move) continue;
          try {
            const model=checks(plan,fresh,before.state,until);
            if (disproved.size && relations(plan,model,{before,after:move.after},disproved).next().done) continue;
            const sample=await witness(row,[move.path],true);
            if (!sample) continue;
            const found=movingWait(plan,model,sample,disproved);
            if (!found) continue;
            const {script,...claim}=found;
            const {relation,proof}=claim;
            if (!relates(relation,sample.before) ||
                !relates(relation,{state:sample.after.state,context:sample.before.context}) ||
                (row.exit && relates(relation,row.exit.before))) {
              result.status="disagreement";
              result.disagreement={check:"caller wait relation",tag:row.tag,relation,sample,exit:row.exit,
                reason:"A guarded SQLite run contradicted the caller wait relation in "+row.tag};
              result.skipped=[...skips];
              return result;
            }
            if (out) {
              proof.file="caller-relation-"+i+".smt2";
              writeFileSync(join(out,proof.file),script,{flag:"wx"});
            }
            row.closed={...claim,sample};
            break;
          } catch (e) { skips.add(e.message.slice(0,120)); }
        }
      }
      // Use only the budget left over from the one-state checks.
      if (result.status==="sampled" && edges.size>=3) try {
        const found=await callerCycle(plan,[...edges.values()],witness,tag=>checks(plan,fresh,{tag},until));
        if (found) {
          const {script,...claim}=found;
          const conflict=result.rows.find(r=>r.exit && cycleMatches(claim,r.exit.before) &&
            (!claim.tags.includes(r.exit.after.state.tag) || r.exit.after.pending.length || r.exit.after.timers.length));
          if (!cycleMatches(claim,claim.sample.before) || cycleMatches(claim,claim.exit.before) || conflict) {
            result.status="disagreement";
            result.disagreement={check:"caller cycle",tags:claim.tags,condition:claim.condition,
              sample:claim.sample,exit:conflict?.exit ?? claim.exit,
              reason:"A guarded SQLite run contradicted the group of idle states"};
            result.skipped=[...skips];
            return result;
          }
          if (out) {
            claim.proof.file="caller-cycle.smt2";
            writeFileSync(join(out,claim.proof.file),script,{flag:"wx"});
          }
          result.cycle=claim;
        }
      } catch (e) { skips.add(e.message.slice(0,120)); }
      // Last priority. Try a stored number at a limit only after all
      // ordinary waits, moving relations and cycles had their chance.
      if (result.status==="sampled" && !result.cycle) for (const row of result.rows) {
        if (row.closed || performance.now()>=until || result.runs>=limits.runs) continue;
        try {
          const model=checks(plan,fresh,{tag:row.tag},until);
          for (const trial of idleBoundaries(plan,probe,model,skips)) {
            if (!idle(trial.before) || !await close(row,trial)) continue;
            if (row.closed?.facts.length) broaden(row,result.rows.indexOf(row));
            if (result.status==="disagreement") return result;
            break;
          }
        } catch (e) { skips.add(e.message.slice(0,120)); }
      }
      // Try to prove one sufficient action everywhere outside the wait.
      // A single exit in SQLite would leave other checkpoints open.
      if (result.status==="sampled" && !result.cycle) for (const [i,row] of result.rows.entries()) {
        if (!row.closed?.facts?.length || performance.now()>=until) continue;
        try {
          const claim=await callerComplement(compiler,file,probe,fresh,row,until,out,i);
          if (claim) { row.otherwise=claim; break; }
        } catch (e) {
          if (e instanceof RequestMismatch || e instanceof CoverageError) {
            result.status="disagreement";
            result.disagreement={check:"caller complement",tag:row.tag,reason:e.message};
            break;
          }
          skips.add("Caller complement · "+e.message.slice(0,100));
        }
      }
    } catch (e) { result.status="unverified"; result.error=e.message.slice(0,180); }
    result.skipped = [...skips];
    return result;
  }
  return { observe,check };
}

function conditions(row) {
  return row.closed.facts.map(f=>f.key+(f.equal ? " = " : " ≠ ")+JSON.stringify(f.value)).join(", ");
}

function another(row) {
  const keys=row.closed.relation?fields(row.closed.relation):row.closed.facts.map(f=>f.key);
  const {before:{state,context:start},trace,after} = row.exit;
  const other = keys.map(k=>k+" = "+JSON.stringify(observed({start,saved:state.value},k))).join(", ");
  const changed = other && other.length<=96 ? " with "+other : "";
  const effect = after.state.tag!==row.tag ? "entered "+after.state.tag :
    after.pending.length ? "queued "+after.pending[0] : "armed "+after.timers[0];
  return "In another run"+changed+", "+trace.at(-1).event+" "+effect+".";
}

export function callerWaitText(row,example=false,digest=row.otherwise?.digest) {
  if (row.closed.relation) return relationLines(row).join(" ")+(example && row.exit?" "+another(row):"");
  const fixed = conditions(row);
  const detail = fixed && fixed.length<=96 ? " with "+fixed : "";
  const text = "SQLite reached idle state "+row.tag+detail+". From there, no sequence of caller inputs ("+
    row.closed.callers.join(", ")+") can leave this state, queue a request or set a timer." +
    (row.closed.wider ? " "+classText(row)+" Other matching values may never reach this wait." : "");
  const rule=otherwiseText(row,digest);
  if (rule) return text+" "+rule+" This includes waits after replay once no request, timer or deferred input remains.";
  return example && row.exit ? text+" "+another(row) : text;
}

export function callerWaitLines(work) {
  const exits = work?.callerExits;
  const row = exits?.status==="sampled" && exits.rows.find(r=>r.closed);
  if (!row) {
    if (exits?.status!=="sampled") return [];
    if (exits.cycle) return cycleLines(exits.cycle);
    const witness = exits.rows.find(r=>r.exit?.completion?.status==="replayed");
    return timerExitLines(witness?.exit.completion);
  }
  if (row.closed.relation) return [...relationLines(row),...(row.exit?[another(row)]:[])];
  const fixed = conditions(row);
  const title = fixed && fixed.length+row.tag.length<=38 ? "Idle in "+row.tag+" with "+fixed :
    "SQLite reached "+row.tag+" with no work pending";
  const lines = [title+". No series of calls can leave this state, queue a request or set a timer."];
  if (row.closed.wider) lines.push(classText(row));
  const rule=exits.digest===work.digest && otherwiseText(row,work.digest);
  if (rule && rule.length<=126) lines.push(rule);
  else if (row.exit) lines.push(another(row));
  return lines;
}
