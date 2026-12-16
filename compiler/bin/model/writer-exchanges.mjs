// Only follow a single live caller, from an actual launch through the
// first queue assignment. Replies on external ports are hypothetical.
// No script is allowed to vouch for a local answer or create a Writer.
import { ContractError } from "../../../runtime/src/index.ts";
import { advance, starts } from "./decision-model.mjs";
import { requireThat, same } from "./load.mjs";
import { ordinary, replay } from "./recurrence-store.mjs";
import { answers, load, Unsupported } from "./recovery.mjs";
import { distinct } from "./sample-values.mjs";
import { fault } from "./source-inputs.mjs";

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

function collect(result, prefix, hits, trials, siblings) {
  const { waiting, trace, write } = result;
  const writer = trace.slice(prefix.length);
  const inputs = writer.map(({ atMs, args, request, reply }) =>
    reply ? { atMs, event:event(request,reply) } : { atMs, init:args });
  const calls = writer.slice(1).map(({ atMs, request }) => ({ ...request, atMs }));
  const caller = { trace:trace.slice(0,prefix.length), waiting };
  for (const [g,anchor] of hits) {
    const request = calls[anchor-1];
    requireThat(request.kind === g.row.request && inputs[anchor].event.kind === g.row.event,
      "Writer replay selected another request");
    const sample = { caller, inputs, anchor, request, answer:inputs[anchor].event,
      write:{ ...write, atMs:0 }, others:calls.filter(c => c !== request) };
    const list = trials.get(g);
    // Check shared record fields on every actual witness, including
    // those where changing the last reply would change the anchor.
    list.push({ sides:[sample], record:true });
    // Only pair siblings differing in the last external answer. In
    // particular the same earlier exchange is held fixed in its entirety.
    const a = siblings.get(g);
    if (!a) siblings.set(g,sample);
    else if (same(a.caller,caller) && same(a.request,request) && same(a.answer,sample.answer) &&
        same(a.inputs.slice(0,-1),inputs.slice(0,-1)) && !same(a.write.payload,write.payload)) {
      const priority = Object.keys(write.payload).filter(k => !same(a.write.payload[k],write.payload[k])).length;
      list.push({ from:"writerQueue", sides:[a,sample], priority });
    }
  }
}

export async function writerExchanges(compiler, file, prior, peerFile, groups, bounds, stats, gaps) {
  const pair = await load(compiler,file,false,peerFile);
  requireThat(pair.local?.writer.compiled === prior.info.digest, "Writer changed during peer selection");
  for (const gap of pair.gaps) gaps.add(gap);
  const p = await ordinary(compiler,pair);
  const trials = new Map(groups.map(g => [g,[]]));
  const result = { ...p.writer, info:{ ...p.writer.info, local:p.local }, writerTrials:trials };
  function reject(e) {
    if (e instanceof ContractError) stats.guarded++;
    else if (fault(e)) stats.rejected++;
    else if (e instanceof Unsupported) gaps.add(e.message);
    else throw e;
  }
  function step(program, path, input, reply) {
    if (stats.decisions >= bounds.decisions) { gaps.add("decisions"); return; }
    stats.decisions++;
    try {
      const { frame, observation } = advance(program,path.at(-1)?.frame,input);
      if (!frame || frame.deferred.length || observation.emits.length) return;
      if (observation.transfers.some(t => t.kind === "reply")) {
        gaps.add("Writer local reply needs owner evidence"); return;
      }
      if (!observation.done) return [...path,{ input, frame, reply }];
    } catch (e) { reject(e); }
  }
  function* children(program,path,queue,caller) {
    const { frame } = path.at(-1);
    if (frame.pending.length !== 1) return;
    const [cmd] = frame.pending;
    let proposals;
    try { proposals = answers(program,cmd,frame.context,gaps,queue,caller); }
    catch (e) { reject(e); return; }
    const candidates = distinct([...alternatives(cmd,proposals.filter(r => r.tag !== "TimedOut"),bounds)]);
    if (candidates.length > bounds.writerReplies) gaps.add("writerReplies");
    for (const reply of candidates.slice(0,bounds.writerReplies)) {
      const input = { atMs:0, event:event(cmd,reply) };
      if (!Object.hasOwn(program.machine.source.states[frame.state.tag].on,input.event.kind)) continue;
      try {
        program.machine.protocol.reply(cmd.kind,reply);
        program.machine.protocol.exchange(cmd.kind,cmd.payload,frame.context,reply,queue);
      } catch (e) { reject(e); continue; }
      const next = step(program,path,input,reply);
      if (next) yield next;
    }
  }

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
      // Only the proposal evaluator needs this wrapper. Every final
      // replay uses the ordinary build and its own fresh persisted queue.
      const { machine } = p.writer, protocol = machine.protocol;
      const decision = (v,s,c) => protocol.decision(v,s,c,batch.queue);
      const w = { ...p.writer, machine:{ ...machine, protocol:{ ...protocol, decision } } };
      const initial = step(w,[],batch.input);
      if (initial) await search(w,initial,path,batch.queue,{ machine:p.machine, context:frame.context });
      // Check all records first. For pairs prefer more differences
      // and then the shortest witness, preserving breadth-first order.
      for (const list of trials.values()) list.sort((a,b) =>
        Number(!!b.record) - Number(!!a.record) || (b.priority ?? 0) - (a.priority ?? 0));
      return result;
    } else if (path.length + 2 < bounds.steps) paths.push(...children(p,path));
  }
  gaps.add("No guarded single-caller Writer prefix");
  return result;

  async function search(w,initial,prefix,queue,caller) {
    const pending = [initial];
    for (const path of pending) {
      if (stats.paths >= bounds.paths) { gaps.add("paths"); return; }
      stats.paths++;
      if (prefix.length + path.length >= bounds.steps) { gaps.add("steps"); continue; }
      const siblings = new Map(), seen = new Set();
      for (const next of children(w,path,queue,caller)) {
        const hits = [...matches(groups,next)];
        if (hits.length) {
          if (stats.replays >= bounds.replays) { gaps.add("replays"); return; }
          stats.replays++;
          try {
            const result = await replay(p,prefix,{ path:next, frontier:true });
            collect(result,prefix,hits,trials,siblings);
          } catch (e) { reject(e); }
        }
        const { reply, frame } = next.at(-1);
        const branch = JSON.stringify([reply.tag, frame.state.tag, frame.pending[0]?.kind]);
        if (!seen.has(branch)) { seen.add(branch); pending.push(next); }
      }
    }
  }
}
