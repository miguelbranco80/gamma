// Can a fixed word of ordinary answers repeat at the decision boundary?
// The graph and concrete repetitions suggest the word. The checker needs
// a separate argument that the inputs we drop cannot affect a future turn.
import { inductionPlan } from "./induction.mjs";
import { hash, requireThat, same } from "./load.mjs";
import { Unsupported } from "./recover-local.mjs";

const digest = v => hash(JSON.stringify(v));
function need(condition, reason) { if (!condition) throw new Unsupported(reason); }

// Erase exactly one delivery ID. Never erase a number in a payload, a
// state, the assigned queue, the context or a reply, even if named id.
function image(frame) {
  need(frame.pending.length === 1 && !frame.waiting, "Need a single remote request");
  need(!frame.timers.length, "An alarm can become due");
  need(!frame.deferred.length, "A queued input can still run");
  const [{ attemptId, ...command }] = frame.pending;
  need(command.safeUntilMs == null, "Dispatch can reach a cutoff");
  requireThat(Number.isSafeInteger(attemptId) && attemptId > 0 && frame.next === attemptId + 1,
    "Expected the latest attempt");
  return { state:frame.state, command };
}

function certificate(p, queue, { start,period,path }) {
  const frames = path.slice(start,start + period + 1).map(s => s.frame);
  const context = frames[0].context;
  requireThat(frames.every(f => same(f.context,context)), "Changing context");
  const images = frames.map(image);
  requireThat(same(images[0],images.at(-1)), "Open decision word");
  const word = images.slice(0,-1).map((live,i) => {
    const { reply,input } = path[start + i + 1];
    const event = live.command.kind + "::" + reply.tag;
    requireThat(input.event.kind === event && input.event.attemptId === frames[i].pending[0].attemptId &&
      same(reply.value,input.event.payload), "Different reply in word");
    return { ...live, reply };
  });
  const data = { schema:1,program:p.info.digest,context,...(queue && { queue }),word };
  // Replay the exact bytes exposed to an independent checker.
  const saved = JSON.parse(JSON.stringify(data));
  requireThat(same(saved,data), "A decision value changed in the cycle file");
  return { ...saved, digest:digest(data) };
}

// No answer can read a transport ID in Gamma. A keyed close is a
// separate consumer of envelope fields, outside this fragment.
export function independent(plan,machine,from,event) {
  need(!machine.keyedReplies?.has(event),"Keyed close needs its receipt");
  const handlers = plan.handlers.filter(h => h.from === from && h.event === event);
  requireThat(handlers.length === 1, "Missing unique handler");
  const { line,ambient } = handlers[0];
  requireThat(ambient && ["bind","cancel","clock"].every(k => ambient[k] === null ||
    Number.isSafeInteger(ambient[k]) && ambient[k] > 0), "Missing handler input information");
  need(ambient.bind === null, "A new attempt ID is bound at L" + ambient.bind);
  need(ambient.cancel === null, "A cancellation can name an attempt at L" + ambient.cancel);
  need(ambient.clock === null, "The handler can read the clock at L" + ambient.clock);
  return line;
}

// One ordinary build, no recipient and no queue mutation. Deliberately
// move the ID and clock to opposite ends of their domains. Also pass
// an opaque marker for the new ID and reject any envelope read. These
// controls can detect disagreement with codegen. Independence itself
// follows from the whole lowered handler check, never from samples.
function step(machine, context, queue, here, next, at, token, timeoutEmits) {
  const { protocol:v, version } = machine;
  const { command, state, reply } = here;
  const kind = command.kind + "::" + reply.tag;
  const event = { kind,...(reply.value !== undefined && { payload:reply.value }) };
  requireThat(machine.inputs.replies.has(kind) && !machine.terminalTags.has(state.tag) &&
    (timeoutEmits === undefined ? !["Expired","UncertainCrash","TimedOut"].includes(reply.tag) :
      same(reply,{ tag:"TimedOut" })), "Wrong answer class for this cycle");
  requireThat(!Object.hasOwn(command,"attemptId") && command.safeUntilMs == null, "Unexpected transport fields");
  v.state(version,state);
  v.command({ ...command,attemptId:1 },context,queue);
  v.reply(command.kind,reply);
  v.exchange(command.kind,command.payload,context,reply,queue);
  if (typeof token === "symbol") {
    const read = () => { throw new Error("Handler inspected a delivery ID"); };
    Object.defineProperties(event,{ attemptId:{ get:read,enumerable:true },claimGen:{ get:read,enumerable:true } });
  } else Object.assign(event,{ attemptId:token-1,claimGen:1 });
  v.event(event);
  let allocations = 0;
  const output = machine.step(state,event,() => { allocations++; return token; },at,context);
  requireThat(allocations === 1 && !output.deferred && same(output.emits,timeoutEmits ?? []) && !output.timers.length &&
    !output.transfers?.length && !output.cancelledAttempts.length, "Another effect on the cycle");
  requireThat(same(output.nextState,next.state) &&
    same(output.outboxCmds,[{ ...next.command,attemptId:token }]), "Decision does not close this cycle");
  // Only an actual numeric ID is a runtime command.
  if (typeof token !== "symbol") v.decision(version,output,context,queue);
}

// Each phase checks an exact state and pending command, consumes that
// answer and returns the next such image. The last returns the first.
// Repeated composition gives the same cycle for every number of turns.
// Rechecking an artifact alone establishes closure, never reachability.
export function checkIteration(compiler,p,proof) {
  const { digest:expected,...data } = proof;
  const { program,context,word,queue } = data;
  requireThat(data.schema === 1 && program === p.info.digest && digest(data) === expected, "Changed program or cycle data");
  requireThat(word.length > 0 && word.length <= 24, "Invalid decision period");
  const plan = inductionPlan(compiler,p.info.file,program);
  const { machine } = p;
  requireThat((machine.local?.role === "writer") === !!queue, "Missing or unexpected assigned queue");
  machine.protocol.context(context);
  const edges = word.map((here,i) => {
    const next = word[(i+1)%word.length], from = here.state.tag;
    const event = here.command.kind + "::" + here.reply.tag;
    const line = independent(plan,machine,from,event);
    for (const [at,id] of [[0,2],[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER],[1,Symbol("fresh")]])
      step(machine,context,queue,here,next,at,id);
    return { from,event,line,to:next.state.tag };
  });
  requireThat(digest(data) === expected, "Changed decision input");
  return edges;
}

export function iteration(compiler,p,queue,route) {
  try {
    const proof = certificate(p,queue,route);
    const edges = checkIteration(compiler,p,proof);
    return { status:"proved", edges, proof,
      scope:"Any number of repetitions of this word of replies in the generated decision law with abstract fresh IDs. The clock can vary over legal instants. These handlers cannot use its value or inspect a fresh ID.",
      conditions:[
        "Start at the shown live state with one pending request, no active alarm, deferred event or local wait. Keep the context and assigned queue fixed. Deliver only matching ordinary replies with the exact recorded values.",
        "Trust checked pure functions and rules, lowering and generated decisions. Each answer consumes its own request and each allocation supplies a fresh transport ID.",
        "No claim about provider behavior, scheduling, delivery, storage, counter capacity, resource limits or the existence of an infinite physical run.",
      ] };
  } catch (e) { return { status:e instanceof Unsupported ? "open" : "unverified",reason:e.message.slice(0,240) }; }
}

// A timeout consumes time. Every command must have a positive duration
// and no cutoff. Each decision must restore the next exact state and
// request, including the one that wraps around. Deterministic emits can
// recur too. A proof checked alone establishes closure, not reachability.
export const maxTimeoutPeriod = 4;
export function checkTimeoutIteration(compiler,p,proof) {
  const { digest:expected,...data } = proof;
  const { program,context,state,command,emits,following = [],queue } = data;
  requireThat(data.schema === "timeout" && program === p.info.digest && digest(data) === expected,
    "Changed program or timeout data");
  const { machine } = p;
  requireThat(Array.isArray(following) && following.length < maxTimeoutPeriod,"Expected a short timeout period");
  requireThat((machine.local?.role === "writer") === !!queue, "Missing or unexpected assigned queue");
  if (queue) {
    requireThat(queue.operation===machine.local.operation && same(queue.tail,{tag:"None"}),"Expected a single assigned caller");
    machine.protocol.arguments({ ...context,head:queue.head,tail:queue.tail });
  }
  machine.protocol.context(context);
  const plan = inductionPlan(compiler,p.info.file,program);
  const word = [{ state,command,emits },...following];
  let line;
  for (const [i,phase] of word.entries()) {
    const { state,command,emits } = phase;
    requireThat(Array.isArray(emits) && Number.isSafeInteger(command.timeoutMs) &&
      command.timeoutMs > 0, "Expected a timed request");
    const source = independent(plan,machine,state.tag,command.kind + "::TimedOut");
    line ??= source;
    const here = { state,command,reply:{ tag:"TimedOut" } };
    for (const [at,id] of [[0,2],[Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER],[1,Symbol("fresh")]])
      step(machine,context,queue,here,word[(i+1)%word.length],at,id,emits);
  }
  requireThat(digest(data) === expected,"Changed timeout input");
  return line;
}

export function timeoutIteration(compiler,p,frames,emits,queue) {
  const context = frames[0].context;
  requireThat(frames.length === emits.length && frames.every(f=>same(f.context,context)), "Changing context or missing emits");
  const [first,...following] = frames.map((f,i)=>({ ...image(f),emits:emits[i] }));
  const data = { schema:"timeout",program:p.info.digest,context,...first,...(following.length && { following }),...(queue && { queue }) };
  const saved = JSON.parse(JSON.stringify(data));
  requireThat(same(saved,data),"A value changed in the timeout file");
  const proof = { ...saved,digest:digest(saved) };
  return { line:checkTimeoutIteration(compiler,p,proof),proof };
}
