// Prefix models suggest inputs. Compare the incoming state to the actual
// new outbox row. The pump that fires a timer can also claim its request.
import { ContractError } from "../../../runtime/src/index.ts";
import { candidates } from "./compare-probe.mjs";
import { pumpIssue, pumpTime } from "./issue-pump.mjs";
import { runAt } from "./request-date-replay.mjs";
import { commitStep, decision } from "./guided-replay.mjs";
import { requireThat, same, wireKey } from "./load.mjs";
import { scriptedRun } from "./scripted-run.mjs";
import { fault, inputsFor, valid } from "./source-inputs.mjs";
import { proposals } from "./source-prefix.mjs";
import { program } from "./upgrade-store.mjs";

const ordinary = name => name?.includes("::") && !/::(Expired|TimedOut|UncertainCrash)$/.test(name);
const seen = ({ field,zone }) => field.examples[zone];
const order = (a,b) => a < b ? "before" : a > b ? "after" : "at";

// Concurrent replies may arrive at a date later than one timeout
// interval from init. Try a later pump and a tight group of replies.
// Preserve every real timeout and never reset an in-flight call.
function* schedules(steps) {
  const last = steps.at(-1);
  if (ordinary(last.event)) {
    const later = steps.slice();
    for (let j = later.length-2; j > 0 && ordinary(later[j].event); j--) {
      const prior = later[j];
      later[j] = { ...prior,fields:{ ...prior.fields,now:Math.max(prior.fields.now,last.fields.now-1) } };
    }
    if (!same(steps,later)) yield later;
  }
  yield steps;
}

async function confirm(p,path,commands,probe) {
  // Include committed deferred replays, exclude the issuing decision.
  // Same-tag re-entry can retain a date despite resetting the timer.
  const stateBefore = path.at(-2)?.frame.state;
  const openedAtMs = path.slice(0,-1).flatMap(s=>s.steps)
    .findLast((s,i,a)=>s.state===stateBefore.tag && a[i-1]?.state!==s.state)?.atMs;
  // One pump can fire the timer and immediately expire its only
  // output. Check both actual commits, the claim and absence of calls
  // instead of requiring a live row after the pump.
  const last = path.at(-1), [command] = commands;
  const {atMs} = last.input;
  if (last.input.event?.timerId && commands.length===1 && last.queued[0].length===1 &&
      last.frame.pending.length===1 && !last.frame.timers.length && !last.frame.deferred.length &&
      atMs>=command.safeUntilMs) {
    const trace = [];
    const result = await runAt(p,path,command,atMs,trace);
    if (result.disagreement) return result;
    const {attemptId,safeUntilMs} = command;
    const {claimedAtMs,claimGen,status} = result;
    const pump = {atMs,attemptId,claimGen,status};
    return {trace,rows:[{attemptId,safeUntilMs,claimedAtMs,pump}],state:stateBefore,atMs,openedAtMs};
  }
  return scriptedRun(p,async run => {
    let prior, state;
    const trace = [];
    for (const step of path) {
      const { event,atMs } = step.input;
      state = prior && run.state();
      let input = step.input;
      if (event?.attemptId && ordinary(event.kind) && !run.calls.some(c => c.attemptId === event.attemptId)) {
        const latest = Math.min(atMs,...prior.frame.timers.map(t => t.due-1),
          ...prior.frame.pending.flatMap(c => c.safeUntilMs === undefined ? [] : [c.safeUntilMs-1]));
        if (latest > prior.input.atMs) input = { ...input,claimAtMs:latest };
      }
      trace.push({ atMs,...await commitStep(run,{ ...step,input }) });
      requireThat(same(run.state(),step.frame.state),"Different stored state");
      prior = step;
    }
    const rows = [];
    for (const { kind,attemptId,safeUntilMs,payload } of commands) {
      const row = run.store.db.prepare("SELECT kind,status,claim_gen,safe_until_ms,payload_json FROM outbox " +
        "WHERE instance_id='sample' AND attempt_id=?").get(attemptId);
      const call = run.calls.find(c => c.attemptId === attemptId);
      const active = call ? row?.status === "Dispatched" && row.claim_gen === 1 &&
        call.kind === kind && call.safeUntilMs === safeUntilMs && call.atMs < safeUntilMs :
        row?.status === "Pending" && row.claim_gen === 0;
      if (!active || row.kind !== kind ||
          !Number.isSafeInteger(safeUntilMs) || row.safe_until_ms !== safeUntilMs ||
          !same(JSON.parse(row.payload_json),payload ?? null))
        return { disagreement:{ kind,attemptId,safeUntilMs,payload,stored:row,call,trace } };
      rows.push({ attemptId,safeUntilMs:row.safe_until_ms,claimedAtMs:call?.atMs });
    }
    const observed = { trace,rows,state,atMs:prior.input.atMs,openedAtMs };
    return probe ? probe(run,observed) : observed;
  },{ startMs:path[0].input.atMs });
}

function remember(result,row,{ trace,rows,state,atMs,openedAtMs }) {
  let index;
  for (const { attemptId,safeUntilMs,claimedAtMs,pump } of rows) {
    function value(key) {
      if (key === "now") return atMs;
      if (key === "safe_until") return safeUntilMs;
      return key.split(".").slice(1).reduce((o,k) => o[wireKey(k)],state.value);
    }
    for (const field of row.relations) {
      const leftMs = value(field.left), rightMs = value(field.right);
      requireThat(Number.isSafeInteger(leftMs) && Number.isSafeInteger(rightMs),"Missing stored date");
      const zone = order(leftMs,rightMs);
      if (field.examples[zone]) continue;
      index ??= result.traces.push(trace)-1;
      const evidence = { trace:index,attemptId,atMs,openedAtMs,safeUntilMs,leftMs,rightMs,claimedAtMs,pump };
      field.examples[zone] = evidence;
      if (!field.possible.includes(zone))
        result.disagreement = { operation:row.operation,check:field.check,zone,evidence };
    }
  }
}

export async function replayIssues(compiler,file,p,plan,goals,result,gaps) {
  const { bounds,explored:x } = result;
  const full = () => result.disagreement || x.decisions >= bounds.decisions || x.replays >= bounds.replays;
  const tried = new Set();
  let fresh;
  async function visit(steps,target,frame,path,limit) {
    const step = steps[path.length];
    if ((frame?.state.tag ?? null) !== step.from) return;
    for (const { input,execute } of candidates([p],inputsFor(p,step,frame,gaps),3)) {
      if (full() || seen(target)) return;
      if (x.decisions >= limit) { gaps.add("decisions per schedule"); return; }
      if (!valid(p,input)) continue;
      if (input.atMs - (path[0]?.input.atMs ?? input.atMs) > bounds.elapsedMs) { gaps.add("clock"); continue; }
      let next;
      x.decisions++;
      try { next = execute(() => decision(p,frame,input)); }
      catch (e) {
        if (e instanceof ContractError || fault(e)) { gaps.add(e.name); continue; }
        throw e;
      }
      if (!next.frame) continue;
      const prefix = [...path,{ input,...next }];
      if (prefix.length < steps.length) {
        if (next.frame.state.tag === step.to) await visit(steps,target,next.frame,prefix,limit);
        continue;
      }
      // A deferred replay can retire an earlier request within the same
      // transaction. Only report the direct decision with a live row.
      if (next.steps.length !== 1) { gaps.add("deferred tail"); continue; }
      const commands = next.queued[0].filter(c => c.kind === target.row.operation);
      if (!commands.length) continue;
      const token = JSON.stringify([target.row.operation,prefix.map(s => s.input)]);
      if (tried.has(token)) continue;
      tried.add(token);
      fresh ??= await program(compiler,file,p);
      x.replays++;
      let confirmed;
      try { confirmed = await confirm(fresh,prefix,commands); }
      catch { gaps.add("unconfirmed prefix"); continue; }
      if (confirmed.disagreement) { result.disagreement = confirmed.disagreement; return; }
      x.confirmed++;
      // A failed optional continuation must not discard a confirmed
      // issuance. Replay it on a fresh database and check the same prefix.
      const test = pumpTime(confirmed,target.row,bounds);
      if (test && !full()) {
        x.replays++;
        try {
          const trial = await confirm(fresh,prefix,commands,(run,again) => same(again,confirmed)
            ? pumpIssue(run,commands[0],test) : { disagreement:{ test,again } });
          if (trial?.disagreement) {
            result.disagreement = { ...trial.disagreement,trace:confirmed.trace };
            return;
          }
          if (trial) { confirmed.rows[0].pump = trial; x.confirmed++; }
          else gaps.add("isolated pump unavailable");
        } catch { gaps.add("unconfirmed pump"); }
      }
      remember(result,target.row,confirmed);
    }
  }
  for (const { steps,target } of proposals(plan,goals,result,gaps,bounds)) {
    for (const schedule of schedules(steps)) {
      if (!seen(target) && !full()) await visit(schedule,target,undefined,[],x.decisions+32);
    }
    if (result.disagreement || goals.every(g => seen(g.target))) break;
    if (full()) { gaps.add("execution budget"); break; }
  }
}
