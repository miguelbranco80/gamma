// A read after a lost write reply is an observable action. Neither a
// shared field name nor even equality identifies a recipient's true key.
import { same } from "./load.mjs";
import { usesArgument } from "./connections.mjs";

function inputs(fields, route) {
  const prefix = route + ".";
  return new Map(fields.filter(f => f.name.startsWith(prefix)).map(f => [f.name.slice(prefix.length), f]));
}

function links(fields, write, read) {
  const before = inputs(fields, write), after = inputs(fields, read);
  const matches = [];
  for (const [to, b] of after) {
    let from = to;
    if (!before.has(to)) {
      // A renamed field needs unambiguous input evidence, never just a
      // matching constant or a value that happened to fit one sample.
      if (!b.stable || !usesArgument(b.term)) continue;
      const candidates = [...before].filter(([, a]) => a.stable && same(a.term, b.term));
      if (candidates.length !== 1) continue;
      from = candidates[0][0];
    }
    const a = before.get(from);
    const relation = !a.stable || !b.stable ? "open" : same(a.term, b.term) ? "same-term" : "other-term";
    matches.push({ from, to, relation, writeSource: a.expression, readSource: b.expression,
      writeLines: [...new Set(a.lines)], readLines: [...new Set(b.lines)] });
  }
  // A common whole record establishes all its projections. A change to
  // just one component should show the component, not two giant records.
  return matches.filter(m => !matches.some(o => {
    const child = (x, y) => x.from.startsWith(y.from + ".") && x.to.startsWith(y.to + ".");
    return o.relation === "same-term" && child(m, o) ||
      m.relation !== "same-term" && o.relation === m.relation && child(o, m);
  }));
}

const at = (payload, path) => path.split(".").reduce((v, k) => v != null && Object.hasOwn(v, k) ? v[k] : undefined, payload);

function afterRestart(p, row) {
  if (p?.status !== "sampled" || p.local || !row.triggers.includes("UncertainCrash")) return;
  for (const [caseIndex, c] of p.cases.entries()) {
    if (c.cut !== "after-write" || c.kind !== row.write || c.saved.work.length !== 1) continue;
    const [saved] = c.saved.work, w = c.interrupted;
    if (saved.status !== "Dispatched" || w.readonly !== false || w.kind !== row.write || saved.kind !== row.write ||
        w.attemptId !== saved.attemptId || w.claimGen !== saved.claimGen || !same(w.payload, saved.payload)) continue;
    for (const [outcomeIndex, outcome] of c.recovery.outcomes.entries()) {
      // A log entry does not decide the next state. Stop at the first
      // intervening event, including a second recovery notification.
      const [event] = outcome.trace;
      const stepIndex = outcome.trace.findIndex((t, i) => i > 0 && (!t.emit || t.send || t.event));
      const r = outcome.trace[stepIndex];
      if (event?.event !== row.write + "::UncertainCrash" || event.deferred !== false ||
          r?.send !== row.read || r.readonly !== true || !(r.attemptId > w.attemptId)) continue;
      for (const link of row.links) {
        if (link.example && !link.example.equal) continue;
        const sent = at(w.payload, link.from), asked = at(r.payload, link.to);
        if (sent === undefined || asked === undefined) continue;
        const equal = same(sent, asked);
        if (!link.example || !equal) link.example = { caseIndex, outcomeIndex, stepIndex, sent, asked, equal };
      }
    }
  }
}

export function lossLookups(current, recovery) {
  const model = current.automatic;
  if (!model || !current.requestSources) return [];
  const kinds = new Map(model.requests.map(r => [r.operation, r.kind]));
  const result = [];
  for (const h of model.history) {
    if (h.kind !== "request" || kinds.get(h.name) !== "read") continue;
    const losses = new Map();
    for (const event of h.triggeredBy) {
      const [write, tag] = event.split("::");
      if (kinds.get(write) !== "write" || !["UncertainCrash", "TimedOut"].includes(tag)) continue;
      if (!losses.has(write)) losses.set(write, []);
      losses.get(write).push(tag);
    }
    for (const [write, triggers] of losses) {
      const row = { write, read: h.name, triggers, links: links(current.requestSources.fields, write, h.name) };
      afterRestart(recovery, row);
      result.push(row);
    }
  }
  return result;
}

export function printLossLookups(rows, pair) {
  const clip = v => v.length > 80 ? v.slice(0, 79) + "…" : v;
  const priority = l => l.example?.equal === false ? 0 : l.relation === "other-term" ? 1 : l.relation === "open" ? 2 : 3;
  const list = rows.flatMap(row => row.links.map(link => ({ row, link })))
    .filter(({ link }) => priority(link) < (pair ? 2 : 4)).sort((a, b) => priority(a.link) - priority(b.link));
  if (!list.length) return;
  console.log("  In the model, a missing write reply can trigger a read");
  for (const { row, link } of list.slice(0, 3)) {
    const a = row.write + "." + link.from, b = row.read + "." + link.to;
    if (link.relation === "same-term") console.log("   ", a, "and", b, "use the same expression after following copies.");
    else if (link.relation === "open") console.log("    Could not establish a common expression for", a, "and", b);
    else console.log("   ", a, "L" + link.writeLines.join(","), "uses", clip(link.writeSource) + ".",
      b, "L" + link.readLines.join(","), "uses", clip(link.readSource));
    if (link.example?.equal === false) console.log("    Before the crash", clip(JSON.stringify(link.example.sent)) +
      ", read after restart", clip(JSON.stringify(link.example.asked)));
  }
  if (list.length > 3) console.log("   ", list.length - 3, "more field comparisons in --json");
}
