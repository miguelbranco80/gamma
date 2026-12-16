import { isDeepStrictEqual as same } from "node:util";

// State only what the two analyses establish. The source follows values
// through *all* constructors. The graph asks whether the answer is required
// before every occurrence. Two equal literals give no evidence of shared input.
export function usesArgument(term) {
  if (!term || typeof term !== "object") return false;
  if (Array.isArray(term)) return term[0] === "arg" || term.slice(1).some(usesArgument);
  return Object.values(term).some(usesArgument);
}

function agreements(groups, target, origin) {
  const pairs = [];
  for (const group of groups) {
    const sources = group.filter(k => k.startsWith(origin + "."));
    const uses = group.filter(k => k.startsWith(target + "."));
    if (!sources.length || !uses.length) continue;
    // Keep the groups intact. Expanding them as a product would cost
    // quadratic space when a single start argument fills many fields.
    pairs.push({ sources, uses });
  }
  // Suppress component fields already covered by a whole matching record.
  const nested = (key, parents) => parents.some(p => key.startsWith(p + "."));
  pairs.sort((a, b) => a.uses[0].length - b.uses[0].length);
  return pairs.filter((group, i) => !pairs.slice(0, i).some(parent =>
    group.sources.every(s => nested(s, parent.sources)) && group.uses.every(u => nested(u, parent.uses))));
}

export function connections(current) {
  if (!current.automatic || !current.requestSources) return [];
  const { history } = current.automatic;
  const { fields, equal } = current.requestSources;
  const prior = new Map(history.filter(r => r.kind === "request").map(h => [h.name, h.alwaysHandled]));
  const terms = new Map(fields.map(f => [f.name, f.term]));
  const groups = equal.filter(names => usesArgument(terms.get(names[0])));
  const answers = [];
  for (const { name, copyFrom, lines } of fields) {
    if (!copyFrom.length || !copyFrom.every(p => p[0] === "input")) continue;
    const request = [...prior.keys()].find(key => name.startsWith(key + "."));
    if (!request) continue;
    const sources = copyFrom.map(([, event, ...path]) => {
      const origin = event.split("::")[0];
      return { event, path, required: prior.get(request).includes(event),
        matches: origin !== request && event.includes("::") && prior.has(origin) ? agreements(groups, request, origin) : [] };
    });
    answers.push({ field: name, lines: [...new Set(lines)], sources });
  }
  return answers;
}

// A handler is reached by an answer to an actual pending request. Only
// compare a request field when all sites issuing into that state agree.
// Different expressions can still yield the same concrete value.
export function originRows(report) {
  const s = report.requestSources;
  if (!s?.replyOrigins) return [];
  const calls = report.automatic?.history.filter(h => h.kind === "request").map(h => h.name) ?? [];
  const stable = s.fields.filter(f => f.stable);
  const result = [];
  for (const { field, sources } of s.replyOrigins) {
    const target = calls.find(op => field.startsWith(op + "."));
    if (!target) continue;
    const replies = sources.map(answer => {
      const op = answer.reply.split("::")[0];
      const incoming = s.replyRequests.find(site => site.operation === op && site.receivedIn === answer.receivedIn);
      const links = [];
      for (const from of incoming?.fields ?? []) {
        if (!from.term) continue;
        const to = stable.find(f => f.name === target + "." + from.name);
        if (!to || op === target) continue;
        const equal = same(from.term, to.term);
        if (equal && !usesArgument(from.term)) continue;
        links.push({ earlier: op + "." + from.name, later: to.name, equal, source: from.expression, use: to.expression,
          fromTerm: from.term, toTerm: to.term });
      }
      return { ...answer, links, lines: incoming?.lines ?? [] };
    });
    result.push({ field, replies });
  }
  return result;
}

export function originLabel(answer) {
  const ago = answer.saturated ? "at least " + answer.later : answer.later;
  const order = answer.later === 0 ? "latest" : ago + (answer.later === 1 ? " later reply of this kind" : " later replies of this kind");
  return answer.reply + " in " + answer.receivedIn + " (" + order + ")";
}
