// Small deterministic data sets from executable wire types. Examples are
// *candidates*, not an enumeration of a type or a solver for predicates.
import { ArithmeticError, defineValues, ProtocolError, RefinementError } from "../../../runtime/src/index.ts";

export function distinct(values) {
  const seen = new Set();
  return values.filter(v => {
    const key = JSON.stringify(v);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function accepts(check) {
  try { check(); return true; }
  catch (error) {
    if (error instanceof ProtocolError || error instanceof RefinementError) return false;
    throw error;
  }
}

// Take one alternative from every field before a second from any field.
// Include lockstep changes to try e.g. two equal names as well as distinct ones.
function records(fields, limit) {
  const entries = Object.entries(fields);
  if (entries.some(([, vs]) => !vs.length)) return [];
  const result = [];
  const base = Object.fromEntries(entries.map(([k, vs]) => [k, vs[0]]));
  result.push(base);
  for (let i = 1; i < limit && result.length < limit * 2; i++) {
    const different = entries.filter(([, vs]) => i < vs.length);
    if (!different.length) break;
    for (const [k, vs] of different) result.push({ ...base, [k]: vs[i] });
    if (different.length > 1) result.push({ ...base, ...Object.fromEntries(different.map(([k, vs]) => [k, vs[i]])) });
  }
  return result;
}

// Extra probes at literal boundaries in generated validators and decisions.
// Neither the presence nor absence of a literal establishes any property.
// Only executable functions supply hints. Ignore source comments and contracts.
export function hints(bindings, machine) {
  const integers = new Set(), strings = new Set();
  for (const fn of [machine.step, machine.init, ...Object.values(bindings)]) {
    if (typeof fn !== "function") continue;
    const text = fn.toString();
    for (const [, op, token] of text.matchAll(/(===?|!==?|<=?|>=?)\s*(-?\d+\b|"[^"\\\n]{1,48}")/g)) {
      if (token.startsWith('"')) {
        if (op.length > 1 && strings.size < 8) strings.add(JSON.parse(token));
      } else {
        const n = Number(token);
        if (integers.size < 32) for (const x of [n, n - 1, n + 1]) if (Number.isSafeInteger(x)) integers.add(x);
      }
    }
  }
  return { integers: [...integers], strings: [...strings] };
}

export function examples(program, root, limit, references = []) {
  const { layout, hints } = program;
  const { check } = defineValues(layout.types);
  const named = new Map();
  function collect(value) {
    if (!value || typeof value !== "object") return;
    for (const [name, v] of Object.entries(value)) {
      if (!named.has(name)) named.set(name, []);
      named.get(name).push(v);
      collect(v);
    }
  }
  // Reuse fields from the submitted subject as well as unrelated values.
  // This exercises equality guards and samples mismatches without asserting
  // that matching the field is required or that a recipient will echo it.
  references.forEach(collect);
  let visits = 0, number = 100;
  function generate(type, field, depth = 0) {
    if (type === null) return [undefined];
    if (depth > 12 || ++visits > 512) return [];
    const child = (t, f = field) => generate(t, f, depth + 1);
    if (typeof type === "string" && Object.hasOwn(layout.types, type)) {
      // A whole valid record keeps correlated fields together. Check the
      // suggested tuple against the real validator before using it.
      const record = program.recordExamples?.get(type);
      if (record && accepts(() => check(type, record, field))) return [record];
      return child(layout.types[type]);
    }
    const [kind, a, b] = typeof type === "string" ? [type] : type;
    let values;
    switch (kind) {
      case "String":
        values = [field + "-1", "same", "", ...hints.strings, field + "-2"];
        break;
      case "Instant": case "Duration": case "AttemptId": case "Int": case "Nat":
        values = [number++, 1, 0, -1, ...hints.integers, 2, 99, 101, 1000, 1000000];
        break;
      case "Bool": values = [true, false]; break;
      case "record":
        values = records(Object.fromEntries(Object.entries(a).map(([k, t]) => [k, child(t, k)])), limit);
        break;
      case "variants": case "Result": case "Option": {
        const variants = kind === "variants" ? a : kind === "Result" ? { Ok: a, Err: b } : { None: null, Some: a };
        const choices = Object.entries(variants).map(([tag, shape]) =>
          child(shape).map(value => shape === null ? { tag } : { tag, value }));
        values = choices.flatMap(vs => vs.slice(0, 1)).concat(choices.flatMap(vs => vs.slice(1)));
        break;
      }
      case "refined": values = child(a); break;
      case "List": case "Set": {
        const items = child(a);
        values = [[], items.slice(0, 1), items.slice(0, 2)];
        break;
      }
      case "Map": {
        const keys = child(a, "key"), vs = child(b, "value");
        values = [[], ...keys.slice(0, 2).flatMap(k => vs.slice(0, 2).map(v => [[k, v]]))];
        break;
      }
      default: throw new Error("Unsupported input shape " + kind);
    }
    return distinct([...(named.get(field) ?? []), ...values]).filter(v => {
      try { return accepts(() => check(type, v, field)); }
      catch (e) {
        // A history search may record a rejected suggestion and try others.
        // Ordinary execution checks must still see arithmetic failures.
        if (!(e instanceof ArithmeticError) || !program.onSampleTrap) throw e;
        program.onSampleTrap(e);
        return false;
      }
    });
  }
  return generate(root, "value").slice(0, limit);
}
