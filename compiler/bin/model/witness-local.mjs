// Build both parties from the selected Gamma files, including the Writer's
// queue-dependent guards. Proposals cannot start a Writer directly in SQLite.
// Two distinct callers must enqueue, flush and (if answered) resume.
import { starts } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { load } from "./recovery.mjs";
import { ordinary, replay } from "./recurrence-store.mjs";
import { writerPlans, queuedWriter } from "./writer-exchanges.mjs";
import { evidence } from "./witness-store.mjs";

const limits = { arguments:4, decisions:1024, writerReplies:16, fields:32, elapsedMs:30*86400000,
  caller:8, writer:10, sqlite:16 };

// Select only decisions from this instance. A resumed caller's payload
// comes from its committed answer, never the proposed external response.
function confirm(p, role, term, model, result) {
  const { trace:history, calls:queue, rows, state, instance, committed } = result;
  const program = role === "task" ? p : p.writer;
  const mine = history.filter(t => t.instance === instance);
  const trace = [], states = [], inputs = [];
  for (const [i,t] of committed.entries()) {
    const { phase, eventKind, nowMs:atMs, stateTag:tag, stateValue:value } = t;
    const event = phase === "Init" ? "init" : eventKind;
    requireThat(!t.deferred && (phase === "Init" || (phase === "Step" &&
      Object.hasOwn(program.machine.source.states[trace.at(-1).state].on,event))), "Expected a handled reply");
    let input;
    if (role === "task" && event === p.local.reply) {
      const [row] = queue;
      requireThat(row.caller === instance && i === mine.length && row.answer_json !== null,
        "Caller has no recorded answer");
      input = { event:{kind:event, payload:JSON.parse(row.answer_json)} };
    } else {
      const h = mine[i];
      requireThat(h?.event === eventKind && h.atMs === atMs && h.state === tag, "Missing matching decision");
      input = h.reply ? { event:{ kind:event, attemptId:h.request.attemptId, claimGen:h.request.claimGen,
        ...(h.reply.value !== undefined && { payload:h.reply.value }) } } : { init:h.args };
    }
    states.push(value === undefined ? {tag} : {tag,value});
    trace.push({ phase,event,state:tag,atMs,deferred:false,ignored:false,input });
    inputs.push({ ...input,atMs });
  }
  const checked = evidence(program,term,{ rows,state,states,trace },model);
  return { ...checked, inputs, local:{ ...p.local, instance, queue, history } };
}

export async function localSample(compiler,file,source,row,model) {
  const role = source.machine.local.role;
  if (role === "task" && model.at(-1)?.event !== source.machine.local.reply)
    return { ...row, reason:"Local task sampling stops at the first reply" };
  const pair = await load(compiler,file);
  requireThat(pair.local?.[role].compiled === source.info.digest, "Local participant changed after verification");
  const p = await ordinary(compiler,pair);
  if (source.linear) (role === "task" ? p : p.writer).linear = source.linear;
  const stats = row.explored = { decisions:0, guarded:0, rejected:0, sqlite:0 };
  const gaps = new Set(pair.gaps);
  const { step, children } = writerPlans(p,limits,stats,gaps,true);
  const agrees = (s,i) => model[i]?.state === s.frame.state.tag &&
    model[i].event === (s.input.event?.kind ?? "init");

  function caller(atMs, guided, first) {
    const pending = [];
    for (const {init} of starts([p],limits)) {
      if (first && p.key && init[p.key] === first[0].input.init[p.key]) continue;
      const path = step(p,[],{ atMs,init });
      if (path) pending.push(path);
    }
    for (const path of pending) {
      const last = path.at(-1);
      if (guided && !agrees(last,path.length-1)) continue;
      if (last.frame.waiting && !last.frame.pending.length &&
          (!guided || path.length + 1 === model.length)) return path;
      if (path.length < limits.caller) pending.push(...children(p,path));
    }
  }
  const first = caller(0,role === "task");
  const next = first && caller(first.at(-1).frame.now,false,first);
  requireThat(next, "Could not prepare two distinct waiting callers");
  stats.sqlite++;
  const { queue,input } = await replay(p,first,undefined,next);
  const tail = { operation:queue.operation, head:queue.tail.value, tail:{tag:"None"} };
  const writer = queuedWriter(p.writer,queue,tail);
  const initial = step(writer,[],input);
  requireThat(initial, "Failed to initialize the Writer using the actual queue");
  const pending = [initial];
  const seen = new Set();
  for (const path of pending) {
    const last = path.at(-1);
    if (role === "writer" && !agrees(last,path.length-1)) continue;
    if (role === "writer" ? path.length === model.length : last.resume) {
      if (stats.sqlite >= limits.sqlite) { gaps.add("SQLite limit"); break; }
      stats.sqlite++;
      try {
        const actual = await replay(p,first,{ path, witness:role },next);
        const proof = confirm(p,role,row.term,model,actual);
        return { ...row, status:"replayed", ...proof, limits, gaps:[...gaps] };
      } catch (e) { row.firstFailure ??= e.message; }
      continue;
    }
    if (path.length >= limits.writer) { gaps.add("Writer depth"); continue; }
    const resumed = path.some(s => s.resume);
    const owner = { machine:p.machine, context:(resumed ? next : first).at(-1).frame.context };
    const w = resumed ? queuedWriter(p.writer,tail) : writer;
    const key = JSON.stringify([path.length,last.frame.state,last.frame.pending.map(c=>c.payload),
      last.frame.now,resumed]);
    if (seen.has(key)) continue;
    seen.add(key);
    for (const child of children(w,path,resumed?tail:queue,owner,resumed?undefined:first)) {
      if (child.at(-1).frame.now <= limits.elapsedMs) pending.push(child);
    }
  }
  return { ...row, status:"unreplayed", limits, gaps:[...gaps],
    reason:"No committed witness with two queued callers and a direct echo from the Writer" };
}
