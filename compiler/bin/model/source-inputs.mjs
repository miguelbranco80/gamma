// Turn symbolic source inputs into candidates for generated validators.
// Only the actual queue can supply a matching claim or a pending timer.
import { ArithmeticError, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";
import { wireKey } from "./load.mjs";
import { examples, distinct } from "./sample-values.mjs";
import { tagSlot } from "./induction-logic.mjs";

export const inputValues = 4;
export const fault = e => e instanceof ArithmeticError || e instanceof RefinementError || e instanceof ProtocolError;
const noKey = (p, k) => !Object.hasOwn(p ?? {}, k);

// Use Gamma spellings for reasoning and the generated wire schema for
// execution. Fill only unmodeled fields (e.g. optional data) from examples.
export function substitute(seed, fields, roles) {
  let value = seed;
  // Choose outer constructors before filling their payloads. Inactive
  // slots are arbitrary model values and must not leak into the event.
  const order = key => key.split(".").length * 2 - Number(tagSlot(key));
  const entries = Object.entries(fields);
  if (entries.some(([k]) => k.includes("#"))) entries.sort(([a],[b]) => order(a)-order(b));
  for (const [name, v] of entries) {
    const [role, ...path] = name.split(".");
    if (!roles.includes(role)) continue;
    function replace(obj, at) {
      if (at === path.length) return v;
      const part = path[at];
      if (part === "#isSome" || part === "#isOk") {
        const tag = part === "#isSome" ? (v ? "Some" : "None") : (v ? "Ok" : "Err");
        return obj?.tag === tag ? obj : { tag };
      }
      if (part.startsWith("#is_")) {
        // Other arms have false indicators, never replacement values.
        const tag = part.slice(4);
        return !v || obj?.tag === tag ? obj : { tag };
      }
      if (part.startsWith("#")) {
        const tag = part.startsWith("#as_") ? part.slice(4) : part.slice(1);
        if (obj?.tag !== tag) return obj;
        return { tag: obj.tag, value: replace(obj.value,at+1) };
      }
      const key = wireKey(part);
      return { ...obj, [key]: replace(noKey(obj,key) ? undefined : obj[key], at + 1) };
    }
    value = replace(value, 0);
  }
  return value;
}

export function inputsFor(p, step, previous, gaps) {
  const { fields, event: kind } = step;
  const { inputs } = p.machine;
  const now = Math.max(previous?.now ?? 0, fields.now);
  const samples = (shape, roles, refs) => {
    let seeds = [];
    try { seeds = examples(p, shape, inputValues, refs); }
    catch { gaps.add("no extra samples"); }
    return distinct([undefined, ...seeds].map(seed => substitute(seed, fields, roles)));
  };
  if (!kind) {
    const key = p.key ? { [p.key]: JSON.stringify(["scope","request-1"]) } : {};
    return samples(["record", p.layout.args], ["start","init"], [])
      .map(init => ({ init: { ...init, ...key }, atMs: fields.now ?? 0 }));
  }
  if (inputs.timers.has(kind)) {
    return previous.timers.flatMap(({name,due},i)=>{
      if (name!==kind) return [];
      const earliest=Math.max(due,previous.now);
      const at=step.lateTimers ? Math.max(earliest,fields.now) : earliest;
      // Avoid a needlessly large solver timestamp when one extra
      // millisecond already exercises the same success or refusal.
      const times=at-earliest>1 ? [earliest+1,at] : [at];
      return times.map(atMs=>({atMs,event:{kind,timerId:i+1,payload:{at:due}}}));
    });
  }
  const payload = (event, value) => value === undefined ? event : { ...event, payload: value };
  if (inputs.events.has(kind)) {
    return samples(p.layout.events[kind], ["input"], [previous.context,...(step.references ?? [])])
      .map(value => ({ atMs: now, event: payload({ kind }, value) }));
  }
  if (!inputs.replies.has(kind)) return [];
  const [op, tag] = kind.split("::");
  if (tag === "UncertainCrash") { gaps.add("crash"); return []; }
  return previous.pending.flatMap(cmd => {
    if (cmd.kind !== op) return [];
    const event = { kind, attemptId: cmd.attemptId, claimGen: 1 };
    if (tag === "Expired") {
      if (!Number.isSafeInteger(cmd.safeUntilMs)) return [];
      const at = Math.max(previous.now, cmd.safeUntilMs);
      return [{ atMs: at, event: payload(event, { at }) }];
    }
    const atMs = tag === "TimedOut" ? previous.now + cmd.timeoutMs : now;
    return samples(p.layout.operations[op].replies[tag], ["input"], [cmd.payload, previous.context])
      .map(value => ({ atMs, event: payload(event, value) }));
  });
}

export function valid(p, input) {
  try {
    const { protocol } = p.machine;
    if (input.init) {
      protocol.arguments(input.init);
      protocol.context(p.machine.extractContext(input.init));
    } else protocol.event(input.event);
    return true;
  } catch (e) {
    if (fault(e)) return false;
    throw e;
  }
}

// Only a replay that reopens a durable store with an outstanding write
// may use this proposal. The runner must actually generate the event.
export function rebootInputs(p,step,frame,gaps) {
  if (!step.event?.endsWith("::UncertainCrash")) return inputsFor(p,step,frame,gaps);
  if (frame.pending.length!==1) return [];
  const [cmd] = frame.pending;
  if (cmd.readonly || cmd.kind+"::UncertainCrash"!==step.event) return [];
  const {attemptId} = cmd;
  return [{atMs:frame.now,event:{kind:step.event,attemptId,claimGen:1,payload:{attemptId}}}];
}
