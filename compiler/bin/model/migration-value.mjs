// Evaluate a single saved value through the actual generated readers.
// The caller supplies provenance. A valid record need not be reachable.
import { sameValue } from "../../../runtime/src/index.ts";
import { fault } from "./source-inputs.mjs";

export function delta(a, b, path = "") {
  if (sameValue(a, b)) return;
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const child = Array.isArray(a) ? "[" + k + "]" : (path ? "." : "") + k;
      const change = delta(Object.hasOwn(a, k) ? a[k] : undefined, Object.hasOwn(b, k) ? b[k] : undefined, path + child);
      if (change) return change;
    }
  }
  const missing = { absent: true };
  return { path, before: a === undefined ? missing : a, after: b === undefined ? missing : b };
}

export function migrateValue([old,next],{state,context},path="") {
  const from = old.machine.version;
  for (const {machine} of [old,next]) {
    machine.protocol.context(context);
    machine.protocol.state(from,state);
  }
  let result, phase = "migrate";
  try {
    result = next.machine.migrate(from,state,context);
    phase = "validate";
    next.machine.protocol.state(next.machine.version,result);
  } catch (error) {
    if (!fault(error)) throw error;
    return {phase,error:{name:error.name,message:error.message}};
  }
  return {result,change:delta(state,result,path)};
}
