// Search chooses data. The generated machine chooses its actual branch.
// Only the real runner may claim a request, deliver a reply or fire a timer.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError, SqliteGammaStore } from "../../../runtime/src/index.ts";
import { enforcedProgram } from "../model/compare-rules.mjs";
import { advance } from "../model/decision-model.mjs";
import { endpoints, evaluate } from "../model/witness-condition.mjs";
import { same, requireThat } from "../model/load.mjs";
import { wakeProbe } from "./eligibility.mjs";
import { outboxJournal } from "./outbox.mjs";
import { scriptedRun } from "../model/scripted-run.mjs";
import { fault, valid, rebootInputs } from "../model/source-inputs.mjs";
import { search } from "./search.mjs";
import { workerLog } from "./transport.mjs";

export const budget = { steps:24, queries:6, decisions:160, replays:8 };
const id = "sample";
const failure = e => ({ name:e.name, message:e.message });
const command = c => ({ attemptId:c.attemptId, kind:c.kind, payload:c.payload ?? null,
  timeoutMs:c.timeoutMs, readonly:Boolean(c.readonly), safeUntilMs:c.safeUntilMs ?? null });

export async function executable(compiler,file,plan) {
  const p = await enforcedProgram(compiler,file,await enforcedProgram(compiler,file));
  requireThat(p.info.digest === plan.digest,"Program changed before replay");
  // Views are an independent observation, never a premise for commit.
  return { ...p,views:{},readViews:p.views,linear:plan.resources?.types };
}

function* realize(p,steps,stats,limits,gaps,history = []) {
  const i = history.length, step = steps[i], previous = history.at(-1)?.frame;
  if ((previous?.state.tag ?? null) !== step.from) return;
  const suggestions = [step];
  if (Object.keys(step.derived).length)
    suggestions.unshift({ ...step,fields:{ ...step.fields,...step.derived } });
  // Symbolic times on a decision can exceed the lifetime of an already
  // claimed request. Also try the earliest reply. Only the actual runner
  // can establish that this request was still outstanding.
  if (previous && p.machine.inputs.replies.has(step.event) && step.fields.now > previous.now)
    suggestions.unshift(...suggestions.map(s=>({ ...s,fields:{...s.fields,now:previous.now} })));
  const seen = new Set();
  for (const suggestion of suggestions) for (const input of rebootInputs(p,
    limits.guide?.[i]?.adapter ? {...suggestion,adapter:true} : suggestion,previous,gaps)) {
    const source = limits.guide?.[i]?.retired;
    if (source !== undefined && input.event?.attemptId !== history.flatMap(h=>h.commands)[source]?.attemptId)
      continue;
    const key = JSON.stringify(input);
    if (seen.has(key)) continue;
    seen.add(key);
    if (stats.decisions >= limits.decisions) { gaps.add("decision budget"); return; }
    stats.decisions++;
    if (!valid(p,input)) { gaps.add("validator rejected input"); continue; }
    const commands = [];
    let frame;
    try {
      ({ frame } = advance(p,previous,input,(_tag,_incoming,result) => commands.push(...result.outboxCmds.map(command))));
    } catch (e) {
      if (!(fault(e) || e instanceof ContractError)) throw e;
      // A proposed path can traverse an earlier failing attempt. The
      // real execution ends there. Let the independent observer decide
      // whether this shorter prefix already answers its question.
      if (i+1 < steps.length) gaps.add("earlier failure");
      yield [...history,{ input,error:failure(e),rule:p.checks.failure(e) }];
      continue;
    }
    if (!frame || (step.to && frame.state.tag !== step.to)) { gaps.add("different branch"); continue; }
    const next = [...history,{ input,frame,commands }];
    if (i+1 === steps.length) yield next;
    else yield* realize(p,steps,stats,limits,gaps,next);
  }
}

export function snapshot(store,id = "sample") {
  const current = store.getState(id);
  // Compare the immutable command columns, including retired rows. Claim
  // generations may have advanced outside a rolled-back reaction.
  const entries = store.db.prepare(`SELECT attempt_id AS attemptId, kind, payload_json,
    readonly, timeout_ms AS timeoutMs, safe_until_ms AS safeUntilMs
    FROM outbox WHERE instance_id=? ORDER BY attempt_id`).all(id);
  const timers = store.db.prepare(`SELECT timer_id AS timerId, name, due_at_ms AS due, status
    FROM timers WHERE instance_id=? ORDER BY timer_id`).all(id).map(r=>({...r}));
  const active = store.db.prepare(`SELECT attempt_id,kind FROM outbox WHERE instance_id=?
    AND status IN ('Pending','Dispatched') ORDER BY attempt_id`).all(id);
  return {current,commands:entries.map(r => command({ ...r,payload:JSON.parse(r.payload_json) })),
    pending:active.map(r=>r.kind),pendingIds:active.map(r=>r.attempt_id),timers};
}

// Observe the inputs and outputs of each generated decision. The
// runner still validates and commits or rejects that very value.
export function recorder(base) {
  const actual = [], entries = [];
  let proposed,call,thrown;
  const wrap = method => (...args) => {
    call = {method,args};
    let result;
    try { result = base[method](...args); }
    catch (e) { thrown = e; throw e; }
    proposed = result.outboxCmds.map(command);
    actual.push(method === "init" ? {init:args[0]} : {event:structuredClone(args[1])});
    entries.push(method === "init" || !!result.entered);
    return result;
  };
  return {
    machine:{...base,init:wrap("init"),step:wrap("step")}, actual, entries,
    get proposed() { return proposed; },
    failure(e) {
      if (!call) return {phase:"delivery"};
      const {method,args} = call;
      const phase = e === thrown ? "decision" : "commit";
      // Use the arguments the runner delivered, including the stored
      // context and clock. A search suggestion can be different.
      if (method === "init") return {phase,init:args[0],now:args[2],start:args[3]};
      return {phase,state:args[0],event:args[1],now:args[3],start:args[4]};
    },
    reset() { proposed = call = thrown = undefined; actual.length = entries.length = 0; }
  };
}

async function confirm(p,path,{capture,cuts,until}) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-path-"));
  const checkpoints = [], aborted = [];
  const witness = { dbPath:join(dir,"store.db"), states:[], reboots:[],
    outbox:cuts ? outboxJournal() : undefined, wake:cuts ? wakeProbe() : undefined,
    onDispatchError:(error,event)=>aborted.push({error,event:structuredClone(event)}),
    afterCommit:store=>checkpoints.push(snapshot(store)) };
  const history = [], commands = [];
  let recorded, end, expected, observed, followUp, prior, transport;
  const captureDecision = recorder(p.machine);
  const {machine,actual,entries} = captureDecision;
  const startMs = path[0].input.atMs;
  try {
    try {
      await scriptedRun({ ...p,machine },async run => {
        transport = run;
        for (let cursor=0;cursor<path.length;) {
          const item = path[cursor];
          const { input,error,rule } = item;
          const event = input.event?.kind ?? "init";
          const before = snapshot(run.store);
          if (capture && item === path.at(-1)) prior = capture(run.store);
          const index = checkpoints.length;
          let result;
          captureDecision.reset();
          try {
            result = await run.step(input);
            if (aborted.length) throw aborted[0].error;
          } catch (e) {
            if (!error || !same(error,failure(e))) throw e;
            if (input.event?.attemptId) {
              // The error must come from this very claim, even if the
              // enclosing pump is still waiting for another adapter.
              const norm = event=>({payload:undefined,...event});
              requireThat(aborted.length === 1 && aborted[0].error === e &&
                same(norm(aborted[0].event),norm(input.event)),"Different aborted reply");
            }
            end = snapshot(run.store);
            requireThat(same(end,before),"Failed decision changed the checkpoint, timer or command history");
            const fired = input.event?.timerId ? { ...input,event:{ ...input.event,timerId:run.due(input) } } : input;
            if (input.event?.attemptId && !event.endsWith("::Expired"))
              requireThat(run.calls.some(c=>c.attemptId === input.event.attemptId &&
                c.claimGen === input.event.claimGen && c.kind === event.split("::")[0]),"Missing handoff");
            const {proposed} = captureDecision;
            history.push({ input:fired, error, rule, rolledBack:true, ...(proposed && { proposed }),
              ...(!rule && {attempt:captureDecision.failure(e)}) });
            expected = error;
            recorded = { result:rule ? "refused" : "failed",error,rule };
            throw e;
          }
          requireThat(!error,"Runner committed a rejected proposal");
          end = snapshot(run.store);
          const {steps,delivered} = result;
          requireThat(steps.length && steps.length === actual.length &&
            steps.slice(1).every(s=>s.phase === "Step"),
            "Runner diverged at decision "+(cursor+1)+" ("+event+"). Got "+actual.length+
            " decisions and "+steps.length+" trace events"+(steps.length ? " "+steps.map(s=>s.phase+"/"+s.event).join(", ") : ""));
          // One pump may commit several transactions. Check actual
          // arguments and durable observations at each cut. A deferred
          // replay in the very same transaction has no intermediate cut.
          for (const [j,s] of steps.entries()) {
            const cut = checkpoints[index+j];
            const earlier = j ? checkpoints[index+j-1] : before;
            requireThat(cut && (!earlier.current || cut.current.version > earlier.current.version),
              "Missing outer commit");
            const expectedItem = path[cursor];
            if (!expectedItem) {
              observed = checkpoints[index+j-1];
              followUp = {trace:steps.slice(j),inputs:actual.slice(j),entered:entries.slice(j),state:end.current.state,
                commands:end.commands,pending:end.pending};
              break;
            }
            const {input:wanted,frame:next} = expectedItem;
            const input = {atMs:s.atMs,...(j ? actual[j] : delivered)};
            if (j) {
              requireThat(!capture && same(input,wanted),"Different automatic input in pump");
            }
            requireThat(!expectedItem.error && next && !s.ignored && !s.deferred &&
              s.event === (wanted.event?.kind ?? "init") && s.atMs === wanted.atMs &&
              same(cut.current.state,next.state),"Different committed decision");
            commands.push(...expectedItem.commands);
            requireThat(same(cut.commands,commands),"Different command history");
            history.push({input,state:s.state,issued:expectedItem.commands.length,
              ...(cuts && {entered:entries[j]}),...(j && {automatic:true})});
            cursor++;
          }
          // A later, speculative input cannot invalidate an earlier
          // witness. Stop only between complete pumps. The caller still
          // has to identify the finding independently after reopening.
          if (cursor < path.length && until?.({result:"committed",history,
            state:end.current.state,commands:end.commands,pending:end.pending})) break;
        }
        recorded = { result:"committed",...(cuts && {wake:run.wake()}) };
      },{ id,startMs,witness });
    } catch (e) {
      if (!expected || !same(expected,failure(e))) throw e;
    }
    const store = new SqliteGammaStore({ dbPath:witness.dbPath,bootId:"check",nowMs:()=>history.at(-1).input.atMs });
    try {
      requireThat(same(snapshot(store),end),"History changed on reopen");
      if (cuts) {
        recorded.reopenedWake = store.deriveWake(id);
        recorded.transport = workerLog(store,transport,id);
        // A launch can be refused before there is an owner or a
        // scheduler history. Keep that replay and its original veto.
        if (end.current) recorded.wakes = witness.wake.reopen(store,id);
      }
    }
    finally { store.close(); }
    const result = observed ?? end;
    return { ...recorded, history, state:result.current?.state, pending:result.pending, commands:result.commands,
      timers:result.timers,reopened:true,reboots:witness.reboots, ...(followUp && {followUp}), ...(capture && {prior}), ...(cuts && {checkpoints}) };
  } finally { rmSync(dir,{recursive:true,force:true}); }
}

// Interpret the complete owner question from the committed checkpoint
// and SQL rows. No inferred facts or monitor registers are read here.
export function observation(p,question,result) {
  if (result.result !== "committed" || !result.state) return;
  const read = { ...p,views:p.readViews };
  const trace = result.history.map(({input,ignored})=>({
    input, phase:input.init ? "Init" : "Step", event:input.event?.kind ?? "init", ignored
  }));
  return evaluate(question.term,{
    ...endpoints(read,result.state),trace,pending:result.pending,sent:result.commands.map(c=>c.kind)
  });
}

export function matches(p,question,result) {
  const answer = observation(p,question,result);
  return answer?.holds === (question.quantifier === "some");
}

// The caller must independently identify the observation in the actual
// execution. A generated step can reach the same state via a different arm.
export async function replay(p,model,question,accept,limits = budget) {
  requireThat(p.info.digest === model.graph.plan.digest,"Different executable");
  requireThat(!p.machine.local,"A local transfer needs a paired execution");
  const stats = { queries:0,inconclusive:0,decisions:0,replays:0 };
  const gaps = new Set();
  try {
    for (const proposal of search(model,question,limits,stats)) {
      for (const path of realize(p,proposal.steps,stats,limits,gaps)) {
        if (stats.replays >= limits.replays) { gaps.add("replay budget"); break; }
        stats.replays++;
        let observed;
        try { observed = await confirm(p,path,limits); }
        catch (e) { gaps.add(e.message.slice(0,200)); continue; }
        if (accept(observed,proposal.digest)) {
          if (observed.history.length < proposal.steps.length)
            stats.prefix = {planned:proposal.steps.length,used:observed.history.length};
          return { observed, query:proposal.digest,stats,gaps:[...gaps] };
        }
        gaps.add("observation did not match");
      }
      if (stats.replays >= limits.replays || stats.decisions >= limits.decisions) break;
    }
  } catch (e) { gaps.add(e.message.slice(0,200)); }
  return { stats,gaps:[...gaps] };
}
