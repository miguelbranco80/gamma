// Differential facts for two versions of one machine. Nothing here is a
// violation of a business rule. Losing a source proof can be as simple as
// moving to an equivalent expression outside the analyzer's vocabulary.
import { originRows, originLabel } from "./connections.mjs";
import { isDeepStrictEqual as same } from "node:util";

const minus = (a, b) => a.filter(x => !b.includes(x));
const by = (rows, key) => new Map(rows.map(row => [key(row), row]));
const amount = n => n === null ? "no finite limit established" : "at most " + n;
const op = r => r.operation;
const join = xs => xs.join(", ");

export function jobEquation(resource, { field, argument, wrapped, prefix, suffix }) {
  const handle = resource + "." + field, request = "request." + argument;
  const [to, from] = wrapped === "handle" ? [handle, request] : [request, handle];
  return to + " = " + [prefix && JSON.stringify(prefix), from, suffix && JSON.stringify(suffix)].filter(Boolean).join(" + ");
}

export function regressions(previous, current) {
  const before = previous.automatic, now = current.automatic;
  const old = previous.requestSources, next = current.requestSources;
  const alerts = [];
  function mark(kind, subject, text, evidence = {}) {
    alerts.push({ kind, subject, text, ...evidence });
  }
  function rise(kind, subject, unit, from, to) {
    if (from !== null && (to === null || to > from)) {
      mark(kind, subject, unit + " changed from " + amount(from) + " to " + amount(to), { from, to, basis: "model" });
    }
  }
  if (before && now) {
    const requests = by(before.requests, op);
    for (const r of now.requests) {
      const a = requests.get(r.operation);
      if (!a) {
        if (r.maxSends !== 0) mark("new-request", r.operation, "A new request can be queued", { basis: "model" });
        continue;
      }
      rise("send-limit", r.operation, "Requests per instance", a.maxSends, r.maxSends);
      if (!a.reissueAfterLoss && r.reissueAfterLoss) {
        mark("retry-after-loss", r.operation, "Can issue again after losing an answer", { basis: "model", witness: r.reissueAfterLoss });
      }
    }
    const writes = by(before.recipientWrites.methods, m => m.method);
    for (const w of now.recipientWrites.methods) {
      const a = writes.get(w.method);
      if (a) rise("payload-limit", w.method, "Distinct request bodies", a.maxDistinctPayloads, w.maxDistinctPayloads);
    }
    const id = h => h.kind + " " + h.name;
    const history = by(now.history, id);
    for (const a of before.history) {
      const b = history.get(id(a));
      if (!b) {
        mark("lost-route", id(a), "Previously reachable in the model", { basis: "model" });
        continue;
      }
      for (const [event, from] of Object.entries(a.minimumHandled ?? {})) {
        const to = b.minimumHandled?.[event];
        if (to > 0 && to < from) mark("fewer-handled", id(a),
          "Minimum " + event + " events fell from " + from + " to " + to, { event, from, to, basis: "model" });
      }
      for (const [field, kind, label] of [
        ["alwaysHandled", "missing-handler", "May occur without handling "],
        ["alwaysQueuedEarlier", "missing-request", "May occur without first queuing "],
        ["triggeredBy", "new-trigger", "Can now follow "],
      ]) {
        const events = field === "triggeredBy" ? minus(b[field], a[field]) : minus(a[field], b[field]);
        if (events.length) mark(kind, id(a), label + join(events), { events, basis: "model" });
      }
    }

    function risk(a, b, subject, keys) {
      for (const [kind, description] of Object.entries(keys)) {
        if (!b[kind]) continue;
        const extra = minus(b[kind].tags, a?.[kind]?.tags ?? []);
        if (!a?.[kind] || extra.length) {
          mark(kind, subject, description + (extra.length ? " in " + join(extra) : ""), { basis: "model", witness: b[kind] });
        }
      }
    }
    risk(before, now, "Progress", {
      noTerminalRoute: "Can lose all routes to a terminal",
      fairActiveLoopWithoutNewCallers: "Work can continue forever after callers stop",
      noStateExit: "Can stay in a nonterminal state without a way out",
    });
    if (!now.fairActiveLoopWithoutNewCallers) {
      risk(before, now, "Progress", { fairActiveLoop: "Work can continue forever with further caller inputs" });
    }
    risk(before.conditionalProgress, now.conditionalProgress, "Service replies", {
      activeLoopWithBoth: "Work can continue even under the additional delivery assumptions",
    });
    risk(before.obligations, now.obligations, "Jobs", {
      neverEmpty: "Can always have a live job", noRouteToEmpty: "Can lose every route to clearing the jobs",
    });
    for (const [rows, key, name, labels] of [
      ["operations", op, op, {
        ignore: "An answer can be ignored", cancelBeforeReply: "Can be cancelled before an answer",
        replaceBeforeReply: "Can be replaced before an answer", sameAttemptForever: "The same request can remain outstanding forever",
      }],
      ["deferred", d => d.event, d => d.event, {
        atTerminal: "An event can be left in a terminal queue", replayIgnored: "An event can be ignored on replay",
        queuedForeverBeforeTerminal: "An event can wait in the queue forever",
      }],
      ["timers", t => [t.state, t.event].join("."), t => t.event, {
        consumedInPlace: "Can fire without rearming", cancelBeforeFiring: "Can be cancelled before firing",
        resetBeforeFiring: "Can be reset before firing", postponedForever: "Can be postponed forever",
      }],
    ]) {
      const baseline = by(before[rows], key);
      for (const r of now[rows]) risk(baseline.get(key(r)), r, name(r), labels);
    }
    const ignored = by(before.ignoredInputs, r => r.state);
    for (const { state, events } of now.ignoredInputs) {
      const added = minus(events, ignored.get(state)?.events ?? []);
      if (added.length) mark("ignored", state, "Now ignores " + join(added), { basis: "model", events: added });
    }
    const windows = by(now.timing.windows, op);
    for (const a of before.timing.windows) {
      const b = windows.get(a.operation);
      if (!b || a.status !== b.status || a.firstOffsetMs !== b.firstOffsetMs || a.constantSource !== b.constantSource) {
        const describe = w => w ? [w.status, w.firstOffsetMs === null ? w.constantSource : w.firstOffsetMs + "ms"].filter(Boolean).join(" ") : "absent";
        mark("cutoff", a.operation, "Cutoff changed from " + describe(a) + " to " + describe(b), { basis: "model", from: a, to: b ?? null });
      }
    }
    // There may be several comparisons on a single timer.
    for (const a of before.timing.guards) {
      if (!now.timing.guards.some(b => same({ ...b, line: 0 }, { ...a, line: 0 }))) {
        const matches = b => b.timer === a.timer && b.state === a.state && b.field === a.field;
        const after = now.timing.guards.filter(matches);
        if (after.length !== 1 || before.timing.guards.filter(matches).length !== 1) {
          mark("timer-test", a.timer, "Earlier clock comparison or timer offset no longer established", { basis: "model", from: a });
          continue;
        }
        const [b] = after;
        const change = [];
        if (a.comparison !== b.comparison) change.push("Clock test changed from " + a.comparison + " to " + b.comparison);
        if (a.afterMs !== b.afterMs) change.push("timer changed from " + a.afterMs + "ms to " + b.afterMs + "ms");
        if (a.entryOffsetMs != null && b.entryOffsetMs != null && a.entryOffsetMs !== b.entryOffsetMs)
          change.push("deadline changed from entry + " + a.entryOffsetMs + "ms to entry + " + b.entryOffsetMs + "ms");
        mark("timer-test", a.timer, change.join(", ") || "Earlier clock comparison no longer established",
          { basis: "model", from: a, to: b, lines: [b.line] });
      }
    }
    if (before.omittedContractItems > now.omittedContractItems) {
      mark("owner-rules", "Owner checks", "Fewer contract items in the source file", { basis: "declarations",
        from: before.omittedContractItems, to: now.omittedContractItems });
    }
    if (!before.openGuards && now.openGuards) {
      mark("guard", "Model", "A data choice is now left open", { basis: "model" });
    }
  }
  if (old && next) {
    const fields = by(next.fields, f => f.name);
    const changed = new Set();
    for (const a of old.fields) {
      const b = fields.get(a.name);
      if (!b || (!a.stable && !a.copyFrom.length)) continue;
      if (a.stable ? same(a.term, b.term) : same(a.copyFrom, b.copyFrom)) continue;
      changed.add(a.name);
      // One changed record can also change its enclosing record. Give
      // the reviewer the leaf with the actual difference.
      if (next.fields.some(f => f.name.startsWith(b.name + "."))) continue;
      mark("source", a.name, "Source changed from " + a.expression + " to " + b.expression,
        { basis: "source", from: a.expression, to: b.expression, lines: b.lines });
    }
    for (const group of old.equal) {
      const retained = group.filter(name => fields.has(name));
      if (retained.length < 2 || next.equal.some(g => retained.every(n => g.includes(n)))) continue;
      // Compare the retained values directly. Never infer equality by
      // comparing two missing terms or two calls to the same service.
      const first = retained.find(name => !changed.has(name)) ?? retained[0];
      const different = retained.filter(n => n !== first && (!fields.get(first).stable || !same(fields.get(first).term, fields.get(n).term)));
      if (different.length) mark("agreement", first, "Equality no longer established with " + join(different),
        { basis: "source", fields: different });
    }
    const origins = by(originRows(current), r => r.field);
    for (const a of originRows(previous)) {
      const b = origins.get(a.field);
      const describe = row => row?.replies.map(({ lines, ...rest }) => rest) ?? [];
      if (same(describe(a), describe(b))) continue;
      const label = row => row?.replies.map(o => originLabel(o) +
        (o.links.length ? " on " + o.links.map(k => k.source.slice(0, 80)).join(", ") : "")).join(" or ") || "unresolved";
      mark("reply-origin", a.field, "Answer origin changed from " + label(a) + " to " + label(b),
        { basis: "source", from: a.replies, to: b?.replies ?? [], lines: fields.get(a.field)?.lines });
    }
    const releases = by(next.releases, r => r.reply);
    for (const a of old.releases) {
      const b = releases.get(a.reply);
      for (const link of a.links) {
        if (b?.resource === a.resource && b.links.some(k => k.field === link.field && k.argument === link.argument && (!link.guarded || k.guarded))) continue;
        mark("job-id", a.reply, "Lost " + (link.guarded ? "guard for " : "match for ") + a.resource + "." + link.field + " = request." + link.argument,
          { basis: "source", link, lines: b?.lines ?? [] });
      }
      for (const link of a.derived ?? []) {
        const replacement = b?.resource === a.resource &&
          b.derived?.find(k => k.field === link.field && k.argument === link.argument);
        if (same(link, replacement)) continue;
        const change = replacement ? "Changed " + jobEquation(a.resource, link) + " to " + jobEquation(b.resource, replacement)
          : "No longer established " + jobEquation(a.resource, link);
        mark("job-id", a.reply, change, { basis: "source", link, lines: b?.lines ?? [] });
      }
    }
    if (!old.truncated && next.truncated) mark("truncated", "Request fields", "Field expansion reached a limit", { basis: "source" });
  }
  return alerts;
}
