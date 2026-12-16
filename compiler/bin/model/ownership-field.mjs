// Two original handles can agree on every field. Which one supplied a
// request argument? Which one did the reply close? Do not guess a key.
import { requireThat, same } from "./load.mjs";

// Only active occurrences of the declared type count. Another record
// can have the same shape. A helper can make a validated copy of either.
function slots({ layout, plain }, { state, resource }, snapshot) {
  const found = [];
  let budget = 4096;
  function visit(t, value, path) {
    requireThat(--budget >= 0 && path.length <= 64, "Request field search limit");
    if (t === null || (!snapshot && found.length >= 2)) return;
    if (t === resource) { found.push({ path, value }); return; }
    if (typeof t === "string") {
      if (Object.hasOwn(layout.types, t)) visit(layout.types[t], value, path);
      return;
    }
    const [kind, a, b] = t;
    const variant = (tag, child) => {
      if (!snapshot || value.tag === tag) visit(child, value?.value, [...path, "value"]);
    };
    if (kind === "record") {
      for (const [name, child] of Object.entries(a)) visit(child, value?.[name], [...path, name]);
    } else if (kind === "refined") visit(a, value, path);
    else if (kind === "variants") for (const [tag, child] of Object.entries(a)) variant(tag, child);
    else if (kind === "Option") variant("Some", a);
    else if (kind === "Result") { variant("Ok", a); variant("Err", b); }
  }
  visit(layout.states[plain.version][state], snapshot?.value, ["value"]);
  return found;
}

// With no concrete snapshot count all alternatives. Even alternatives
// that cannot coexist may suggest a search. Only a replay can answer it.
export function canHoldTwo(pair, site) {
  return slots(pair, site).length > 1;
}

export function fieldReads(pair, site, history, result) {
  const { command, queued } = result;
  const source = pair.fieldSources.get(command);
  if (!source) return;
  const { step, copies } = history[queued];
  const original = v => copies.get(v) ?? v;
  requireThat(step.nextState.tag === site.state, "Different issuing state");
  const held = slots(pair, site, step.nextState);
  const closed = held.find(item => same(item.path, result.slots[0]));
  if (!closed || new Set(held.map(h => original(h.value))).size !== held.length) return;
  const reads = [];
  for (const { argument, holder, line, field } of source.fields) {
    const from = held.find(item => original(item.value) === original(holder));
    if (!from) continue;
    requireThat(same(from.value, holder) && Object.hasOwn(holder, field) && Object.hasOwn(command.payload, argument) &&
      same(command.payload[argument], holder[field]), "The request differs from its original field");
    reads.push({ argument, line, field, slot: from.path, handle: from.value, different: from !== closed });
  }
  return { sendLine: source.line, reads };
}
