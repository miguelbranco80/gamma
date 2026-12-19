import { requireThat } from "./load.mjs";

export function model(query, text) {
  // The compiler declares only Booleans and integers. String equality
  // classes get distinct, deterministic representatives for concrete replay.
  function decode(type, token) {
    if (type === "boolean") {
      requireThat(token === "true" || token === "false", "Invalid Boolean model");
      return token === "true";
    }
    const i = BigInt(token.replace(/^\(-\s+(\d+)\)$/, "-$1"));
    if (type === "number") {
      requireThat(Number.isSafeInteger(Number(i)), "Unsafe model integer");
      return Number(i);
    }
    requireThat(type === "string", "Unknown model type");
    if (i >= 0 && i < query.strings.length) return query.strings[Number(i)];
    let s = "input-" + i;
    while (query.strings.includes(s)) s = "_" + s;
    return s;
  }
  requireThat(text.startsWith("(") && text.endsWith(")"), "Malformed solver assignment");
  let rest = text.slice(1, -1).trim();
  const pairs = query.variables.map(({ id, type, field }) => {
    const m = /^\((x\d+(?:_\d+)?)\s+(true|false|\d+|\(-\s+\d+\))\)/.exec(rest);
    requireThat(m && m[1] === id, "Missing model entry " + id);
    rest = rest.slice(m[0].length).trim();
    return [field, decode(type, m[2])];
  });
  requireThat(!rest && Object.keys(Object.fromEntries(pairs)).length === pairs.length, "Ambiguous model");
  return Object.fromEntries(pairs);
}

// Convert a complete, typed model to the values consumed by generated
// protocols. A slot for an unselected arm is only a solver placeholder.
export function wire(value) {
  if (!value || typeof value !== "object") return value;
  const keys = Object.keys(value);
  if (Object.hasOwn(value, "#isSome")) {
    requireThat(typeof value["#isSome"] === "boolean" && Object.hasOwn(value, "#Some") &&
      keys.length === 2, "Incomplete optional input");
    return value["#isSome"] ? { tag: "Some", value: wire(value["#Some"]) } : { tag: "None" };
  }
  if (Object.hasOwn(value, "#isOk")) {
    requireThat(typeof value["#isOk"] === "boolean" && Object.hasOwn(value, "#Ok") &&
      Object.hasOwn(value, "#Err") && keys.length === 3, "Incomplete result input");
    const tag = value["#isOk"] ? "Ok" : "Err";
    return { tag, value: wire(value["#" + tag]) };
  }
  requireThat(!keys.some(k => k.startsWith("#")), "Missing constructor in solver input");
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, wire(v)]));
}
