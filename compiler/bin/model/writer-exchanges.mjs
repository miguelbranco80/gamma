// First follow one real caller to a queued write. Then try a second
// ticket in the same batch. Only the store can assign a Writer or resume
// an earlier caller. External replies are hypothetical in both searches.
import { ContractError } from "../../../runtime/src/index.ts";
import { advance, starts } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { ordinary, replay } from "./recurrence-store.mjs";
import { answers, load, Unsupported } from "./recovery.mjs";
import { distinct } from "./sample-values.mjs";
import { fault } from "./source-inputs.mjs";
import { contains } from "./recover-local.mjs";
import { prioritize, retries } from "./writer-retries.mjs";

const event = (cmd, reply) => ({
  kind: cmd.kind + "::" + reply.tag, attemptId: cmd.attemptId, claimGen: cmd.claimGen ?? 1,
  ...(reply.value === undefined ? {} : { payload:reply.value }),
});

function* alternatives(cmd, replies, bounds) {
  // Include echoes of nested request fields, e.g. a revision in an edit.
  let visited = 0;
  function* scalars(x) {
    if (++visited > bounds.fields) return;
    if (x && typeof x === "object") { for (const child of Object.values(x)) yield* scalars(child); }
    else yield x;
  }
  yield* replies;
  const echoes = [...scalars(cmd.payload)];
  for (const r of replies.slice(0,bounds.writerReplies)) if (r.value !== undefined && typeof r.value !== "object")
    for (const value of echoes) if (typeof value === typeof r.value) yield { tag: r.tag, value };
}

// A lookup can echo values sent on an earlier write. Prefer reusing
// a scalar when exactly one field of that type was sent. This is a
// proposal only. Both caller and Writer must accept the resulting reply.
function* echoedWrite(path,proposals) {
  const prior = path.slice(0,-1).findLast(s => s.frame.pending.length === 1 && !s.frame.pending[0].readonly);
  if (!prior) return;
  const fields = Object.values(prior.frame.pending[0].payload);
  for (const {tag,value} of proposals) {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.hasOwn(value,"tag")) continue;
    const record = { ...value };
    for (const [key,v] of Object.entries(value)) {
      if (typeof v === "object") continue;
      const options = fields.filter(x => typeof x === typeof v);
      if (options.length === 1) record[key] = options[0];
    }
    if (!same(value,record)) yield {tag,value:record};
  }
}

// Only the proposal evaluator needs this wrapper. An atomic reply
// advances the prefix for outgoing sends in the same decision.
export function queuedWriter(writer,queue,remaining) {
  const {machine} = writer, {protocol} = machine;
  const decision = (v,s,c) => protocol.decision(v,s,c,
    remaining && s.transfers?.[0]?.kind === "reply" ? remaining : queue);
  return {...writer,machine:{...machine,protocol:{...protocol,decision}}};
}

function* matches(groups, path) {
  const { frame } = path.at(-1);
  const [cmd] = frame.pending;
  if (frame.pending.length !== 1 || cmd.readonly || cmd.attemptId < path.at(-2).frame.next) return;
  for (const g of groups) {
    const { row } = g;
    if (row.reason || row.operation !== cmd.kind || row.source !== "reply") continue;
    // Retain the earlier occurrence even when a loop handles the same
    // event again. The direct scope always selects the final occurrence.
    const anchor = path.findIndex(({input}, i) => (row.later || i === path.length - 1) &&
      input.event?.kind === row.event && path[i-1].frame.state.tag === row.receivedIn);
    if (anchor > 0) yield [g,anchor];
  }
}

function collect(result, prefix, hits, trials, siblings, second, earlier) {
  const { waiting, trace, write, batch } = result;
  const start = prefix.length + (second?.length ?? 0);
  const writer = trace.slice(start);
  const inputs = writer.map(({ atMs, args, request, reply }) =>
    reply ? { atMs, event:event(request,reply) } : { atMs, init:args });
  const calls = writer.slice(1).map(({ request },i) => ({ ...request, atMs:writer[i].atMs }));
  const caller = { trace:trace.slice(0,prefix.length), waiting:batch?.assigned[0] ?? waiting };
  const continuation = batch && { second:{trace:trace.slice(prefix.length,start),waiting},
    resumed:batch.resumed, rows:batch.rows };
  for (const [g,anchor] of hits) {
    const request = calls[anchor-1];
    requireThat(request.kind === g.row.request && inputs[anchor].event.kind === g.row.event,
      "Writer replay selected another request");
    const sample = { caller, ...(continuation && {continuation}), inputs, anchor, request, answer:inputs[anchor].event,
      write:{ ...write, atMs:writer.at(-1).atMs }, others:calls.filter(c => c !== request) };
    const list = trials.get(g);
    // Check shared record fields on every actual witness, including
    // those where changing the last reply would change the anchor.
    list.push({ sides:[sample], record:true });
    // Compare a different second ticket while keeping every Writer
    // answer and the entire first caller's history fixed.
    if (continuation) {
      const previous = earlier.get(g);
      if (!previous) earlier.set(g,sample);
      else if (same(previous.caller,caller) && same(previous.request,request) &&
          same(previous.answer,sample.answer) && same(previous.inputs.slice(1),inputs.slice(1)) &&
          same(previous.continuation.resumed,continuation.resumed) &&
          !same(previous.continuation.second.trace[0].args,continuation.second.trace[0].args) &&
          !same(previous.write.payload,write.payload)) {
        list.push({from:"secondCaller",sides:[previous,sample]});
      }
    }
    // Also pair siblings differing only in the last external answer.
    const a = siblings.get(g);
    if (!a) siblings.set(g,sample);
    else if (same(a.caller,caller) && same(a.request,request) && same(a.answer,sample.answer) &&
        same(a.inputs.slice(0,-1),inputs.slice(0,-1)) && !same(a.write.payload,write.payload)) {
      const priority = Object.keys(write.payload).filter(k => !same(a.write.payload[k],write.payload[k])).length;
      list.push({ from:"writerQueue", sides:[a,sample], priority });
    }
  }
}

// Shared proposal generator. Each consumer must replay every selected
// path with the real queue. Data sampling alone cannot establish a call.
export function writerPlans(p, bounds, stats, gaps, allowTimeout = false) {
  function reject(e) {
    if (e instanceof ContractError) stats.guarded++;
    else if (fault(e)) stats.rejected++;
    else if (e instanceof Unsupported) gaps.add(e.message);
    else throw e;
  }
  function step(program, path, input, reply, first) {
    if (stats.decisions >= bounds.decisions) { gaps.add("decisions"); return; }
    stats.decisions++;
    try {
      const { frame, observation } = advance(program,path.at(-1)?.frame,input);
      if (!frame || frame.deferred.length || observation.emits.length) return;
      const transfer = observation.transfers.find(t => t.kind === "reply");
      let resume;
      if (transfer) {
        if (!first) return;
        const before = first.at(-1).frame;
        const request = path.at(-1).frame.pending[0];
        if (!same(transfer.subject,before.waiting.subject) || !contains(request.payload,transfer.subject) ||
            !same(transfer.value,reply.value)) {
          gaps.add("Writer reply needs more than an echo for the original queued subject"); return;
        }
        // Predict the nested step for comparison only. The store must
        // derive this event from the real Writer reply during replay.
        const local = { atMs:input.atMs, event:{kind:p.local.reply,payload:transfer.value} };
        p.machine.protocol.exchange(p.local.operation,transfer.subject,before.context,
          {tag:p.local.reply.split("::")[1],value:transfer.value});
        if (stats.decisions >= bounds.decisions) { gaps.add("decisions"); return; }
        stats.decisions++;
        const committed = advance(p,before,local);
        if (!committed.frame || committed.frame.deferred.length || committed.observation.transfers.length ||
            committed.observation.emits.length) { gaps.add("Another handoff on resume"); return; }
        resume = { input:local, frame:committed.frame };
      }
      if (!observation.done) return [...path,{ input, frame, reply, resume }];
    } catch (e) { reject(e); }
  }
  function candidate(program,path,queue,first,reply) {
    const {frame} = path.at(-1);
    const [cmd] = frame.pending;
    const atMs = frame.now + (reply.tag === "TimedOut" ? cmd.timeoutMs : 0);
    const input = { atMs, event:event(cmd,reply) };
    if (atMs > bounds.elapsedMs || !Object.hasOwn(program.machine.source.states[frame.state.tag].on,input.event.kind)) return;
    try {
      program.machine.protocol.reply(cmd.kind,reply);
      program.machine.protocol.exchange(cmd.kind,cmd.payload,frame.context,reply,queue);
    } catch (e) { reject(e); return; }
    return step(program,path,input,reply,first);
  }
  function* children(program,path,queue,caller,first) {
    const { frame } = path.at(-1);
    if (frame.pending.length !== 1) return;
    const [cmd] = frame.pending;
    let proposals;
    try { proposals = answers(program,cmd,frame.context,gaps,queue,caller); }
    catch (e) { reject(e); return; }
    const allowed = allowTimeout ? proposals : proposals.filter(r => r.tag !== "TimedOut");
    const candidates = distinct([...(first && cmd.readonly ? echoedWrite(path,allowed) : []),
      ...alternatives(cmd,allowed,bounds)]);
    if (candidates.length > bounds.writerReplies) gaps.add("writerReplies");
    for (const reply of candidates.slice(0,bounds.writerReplies)) {
      const next = candidate(program,path,queue,first,reply);
      if (next) yield next;
    }
  }

  return { reject, step, candidate, children };
}

export async function writerExchanges(compiler, file, prior, peerFile, groups, bounds, stats, gaps) {
  const pair = await load(compiler,file,false,peerFile);
  requireThat(pair.local?.writer.compiled === prior.info.digest, "Writer changed during peer selection");
  for (const gap of pair.gaps) gaps.add(gap);
  const p = await ordinary(compiler,pair);
  const trials = new Map(groups.map(g => [g,[]]));
  const routes = new Map();
  const result = { ...p.writer, info:{ ...p.writer.info, local:p.local }, writerTrials:trials };
  const { reject, step, candidate, children } = writerPlans(p, bounds, stats, gaps);

  // Solve for one real batch first. The only source of the Writer's
  // arguments is the committed queue. A failed guard earns no fallback.
  const paths = [];
  for (const init of starts([p], { arguments:bounds.writerInputs })) {
    const path = step(p,[],init);
    if (path) paths.push(path);
  }
  for (const path of paths) {
    if (stats.paths >= bounds.paths || stats.replays >= bounds.replays) { gaps.add("caller budget"); break; }
    stats.paths++;
    const { frame } = path.at(-1);
    if (frame.waiting && !frame.pending.length) {
      let batch;
      stats.replays++;
      try { batch = await replay(p,path); }
      catch (e) { reject(e); continue; }
      const w = queuedWriter(p.writer,batch.queue);
      const initial = step(w,[],batch.input);
      if (initial) await search(w,initial,path,batch.queue,{ machine:p.machine, context:frame.context });
      if (groups.some(g => !g.row.reason && g.row.source === "reply")) await continueBatch(path);
      // Check all records first. For pairs prefer more differences
      // and then the shortest witness, preserving breadth-first order.
      for (const list of trials.values()) list.sort((a,b) =>
        Number(!!b.record) - Number(!!a.record) || (b.priority ?? 0) - (a.priority ?? 0));
      return result;
    } else if (path.length + 2 < bounds.steps) paths.push(...children(p,path));
  }
  gaps.add("No guarded single-caller Writer prefix");
  return result;

  async function search(w,initial,prefix,queue,caller,second,remaining,earlier) {
    const pending = [initial];
    for (const path of pending) {
      if (stats.paths >= bounds.paths) { gaps.add("paths"); return; }
      stats.paths++;
      const resumed = path.some(s => s.resume);
      if (second ? prefix.length + second.length + path.length + 1 >= bounds.writerBatchSteps :
          prefix.length + path.length >= bounds.steps) { gaps.add("steps"); continue; }
      const siblings = new Map(), seen = new Set();
      const owner = resumed ? {machine:p.machine,context:second.at(-1).frame.context} : caller;
      const program = resumed ? queuedWriter(p.writer,remaining) : w;
      const options = children(program,path,resumed ? remaining : queue,owner,second && !resumed ? prefix : undefined);
      let confirmed = 0;
      for (const next of resumed ? prioritize([...options]) : options) {
        const hits = !second || next.some(s => s.resume) ? [...matches(groups,next)] : [];
        if (hits.length) {
          if (stats.replays >= bounds.replays) { gaps.add("replays"); return; }
          if (await confirm(next,hits,siblings)) {
            if (!second) {
              for (const [g] of hits) if (!routes.has(g)) routes.set(g,next);
            } else {
              confirmed++;
              if (confirmed === 1) await repeat(next,hits);
              if (confirmed === bounds.writerBatchAnswers) break;
            }
          }
        }
        const { reply, frame } = next.at(-1);
        const branch = JSON.stringify([reply.tag, frame.state.tag, frame.pending[0]?.kind]);
        if (!seen.has(branch)) { seen.add(branch); pending.push(next); }
      }
      // One batch is followed to its first confirmed write after a
      // handoff. A new second ticket gets an independent fresh database.
      if (second && siblings.size) return;
    }

    async function confirm(path,hits,group) {
      stats.replays++;
      try {
        const result = await replay(p,prefix,{path,frontier:true},second);
        collect(result,prefix,hits,trials,group,second,earlier);
        return true;
      } catch (e) { reject(e); }
    }

    async function repeat(baseline,hits) {
      for (const {group,stages} of retries(routes,baseline,hits)) {
        // Include Writer initialization and the nested resume in the step limit.
        if (prefix.length + second.length + stages.length + 2 > bounds.writerBatchSteps) {
          gaps.add("writerBatchSteps");
          continue;
        }
        if (stats.paths >= bounds.paths || stats.replays >= bounds.replays) { gaps.add("batch budget"); return; }
        stats.paths++;
        let next = initial, reached = false;
        for (const stage of stages) {
          const active = next.some(s => s.resume);
          const {frame} = next.at(-1);
          const [cmd] = frame.pending;
          if (frame.pending.length !== 1 || !stage.input.event.kind.startsWith(cmd.kind+"::")) { next = null; break; }
          const tryReply = r => candidate(active ? queuedWriter(p.writer,remaining) : w,next,
            active ? remaining : queue,active ? undefined : prefix,r);
          // A read can legitimately find no decision after a timeout.
          // Prefer that path to assuming the recipient lost a write.
          let proposed;
          if (stage.input.event.kind === group.row.event) reached = true;
          if (!reached && !cmd.readonly &&
              Object.hasOwn(w.layout.operations[cmd.kind].replies,"TimedOut")) {
            const timeout = tryReply({tag:"TimedOut"});
            if (timeout && timeout.at(-1).frame.state.tag === stage.frame.state.tag) proposed = timeout;
          }
          next = proposed ?? tryReply(stage.reply);
          if (!next) break;
        }
        if (!next?.some(s=>s.resume)) continue;
        const matched = [...matches([group],next)];
        if (matched.length) await confirm(next,matched,new Map());
      }
    }
  }

  async function continueBatch(prefix) {
    const first = prefix[0].input.init;
    const inputs = [...starts([p],{arguments:bounds.writerBatchInputs})];
    const changed = ({init}) => Object.keys(first).filter(k => k !== p.key && !same(first[k],init[k])).length;
    const alternate = inputs.sort((a,b) => changed(b)-changed(a))[0];
    const earlier = new Map();
    for (const [i,sample] of [{init:first},alternate].entries()) {
      if (!sample) continue;
      const init = { ...sample.init };
      if (p.key) init[p.key] = JSON.stringify(["scope","batch-" + (i+2)]);
      const path = step(p,[],{atMs:0,init});
      if (!path) continue;
      const candidates = [path];
      for (const second of candidates) {
        if (stats.paths >= bounds.paths || stats.replays >= bounds.replays) { gaps.add("batch budget"); return; }
        stats.paths++;
        const {frame} = second.at(-1);
        if (!frame.waiting || frame.pending.length) {
          if (second.length + prefix.length + 2 < bounds.writerBatchSteps) {
            const options = [...children(p,second)];
            // Prefer replies carrying the actual second caller's data
            // over a fixed example shared by both tasks.
            const echoed = path => Number(!!contains(frame.pending[0].payload,path.at(-1).reply.value));
            candidates.push(...options.sort((a,b) => echoed(b) - echoed(a)));
          }
          continue;
        }
        try {
          stats.replays++;
          const batch = await replay(p,prefix,undefined,second);
          const remaining = {operation:batch.queue.operation,head:batch.queue.tail.value,tail:{tag:"None"}};
          const w = queuedWriter(p.writer,batch.queue,remaining);
          const initial = step(w,[],batch.input);
          const owner = {machine:p.machine, context:prefix.at(-1).frame.context};
          if (initial) await search(w,initial,prefix,batch.queue,owner,second,remaining,earlier);
        } catch (e) { reject(e); }
        break;
      }
    }
  }
}
