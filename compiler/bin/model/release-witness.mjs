// The source pass can suggest a comparison, but two different expressions
// need not produce different values. Look for a short synthetic history,
// then check the actual claim and executed close in fresh SQLite stores.
import { ArithmeticError, ContractError, ProtocolError, RefinementError, SqliteGammaStore, sameValue } from "../../../runtime/src/index.ts";
import { actions, advance, starts } from "./decision-model.mjs";
import { compile, requireThat, same, wireKey } from "./load.mjs";
import { program } from "./upgrade-store.mjs";

const bounds = { depth: 8, limit: 1024, replays: 16, historiesPerSite: 16, arguments: 6, payloads: 3, replay: 2, elapsedMs: 86400000 };
export const needsReleaseReplay = r => r.risks?.length || (r.sites?.length && !r.links.length && !r.derived?.length);

function rows(report) {
  const result = [];
  for (const release of report?.requestSources?.releases ?? []) {
    if (!needsReleaseReplay(release)) continue;
    const { reply, resource, sites = [], risks } = release;
    const location = (s, line, n) => JSON.stringify([s, line, n]);
    const count = new Map();
    for (const s of sites) {
      const key = location(s.state, s.line, s.ordinal);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    const candidates = risks?.length ? risks : sites.map(s => ({
      state: s.state, closeLine: s.line, closeOrdinal: s.ordinal, unpaired: true,
    }));
    for (const r of candidates) {
      const unique = Number.isSafeInteger(r.closeOrdinal) && r.closeOrdinal > 0 &&
        count.get(location(r.state, r.closeLine, r.closeOrdinal)) === 1;
      result.push({ ...r, reply, resource, unique });
    }
  }
  // Keep named comparisons first when the candidate count is capped.
  return result.sort((a, b) => Number(!!a.unpaired) - Number(!!b.unpaired));
}

const label = ({ reply, resource, state, closeLine, closeOrdinal, field, argument }) =>
  ({ reply, resource, state, closeLine, closeOrdinal, ...(field && { field, argument }) });

// With no credible field pairing, compare the entire values. Two accepted
// closes at one site can refute determination in one direction without
// claiming either value is the right business key.
function fixed(first, second) {
  const request = sameValue(first.request, second.request);
  const handle = sameValue(first.handle, second.handle);
  if (request !== handle) return request ? "request" : "handle";
}

function comparison(r, state, event, command, closes) {
  if (event.kind !== r.reply || state.tag !== r.state || command?.kind !== r.reply.split("::")[0]) return;
  // A branch can queue the next request without releasing anything.
  // Reading a plausible field of the old state would invent a close.
  const [close] = closes;
  if (closes.length !== 1 || close.state !== r.state || close.line !== r.closeLine ||
      close.ordinal !== r.closeOrdinal || !same(close.event, event)) return;
  if (r.unpaired) {
    if (command.payload !== undefined && close.handle !== undefined) return { request: command.payload, handle: close.handle };
    return;
  }
  if (r.payloadKey !== wireKey(r.argument) || !Object.hasOwn(command.payload, r.payloadKey)) return;
  const issued = command.payload[r.payloadKey], key = wireKey(r.field);
  if (!close.handle || !Object.hasOwn(close.handle, key)) return;
  const closed = close.handle[key];
  if (typeof issued !== typeof closed || !["number", "string", "boolean"].includes(typeof issued)) return;
  return { issued, closed };
}

function replay({ plain, observed, closes }, r, trace, expected) {
  let now = 0;
  const id = "sample";
  const open = () => new SqliteGammaStore({ dbPath: ":memory:", bootId: "fresh", nowMs: () => now });
  const store = open();
  let other;
  try {
    other = open();
    function both(run) {
      const ordinary = run(store, plain);
      requireThat(same(ordinary, run(other, observed)), "The observer changed the SQLite replay");
      return ordinary;
    }
    both((db, machine) => db.createInstance(machine, id, trace[0].init));
    const claims = new Map();
    const actual = [trace[0]];
    for (const input of trace.slice(1)) {
      now = input.atMs;
      const event = { ...input.event };
      if (event.timerId !== undefined) {
        const timer = both(db => db.findDueTimers(id, now)).find(t => t.name === event.kind && t.dueAtMs === event.payload.at);
        if (!timer) return;
        event.timerId = timer.timerId;
      }
      if (event.attemptId !== undefined) {
        for (const c of both((db, machine) => db.claimPendingOutbox(id, now, machine.protocol.command))) claims.set(c.attemptId, c);
        const c = claims.get(event.attemptId);
        if (!c || c.claimGen !== event.claimGen || c.kind !== event.kind.split("::")[0]) return;
      }
      actual.push({ atMs: now, event });
      const last = actual.length === trace.length;
      const claim = claims.get(event.attemptId);
      const before = last && both(db => db.getState(id)).state;
      closes.length = 0;
      const step = both((db, machine) => db.dispatchEvent(machine, id, event));
      if (!step.accepted || step.duplicate) return;
      // Equal returns alone can hide a different queued request, clock
      // or next attempt number. Compare the committed work as well.
      for (const table of ["envelopes", "outbox", "timers", "deferred_inbox"]) {
        both(db => db.db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all());
      }
      if (!last || step.deferred) continue;
      const values = comparison(r, before, event, claim, closes);
      if (!values || !same(expected, values) || (!r.unpaired && values.issued === values.closed)) return;
      // All earlier requests in the batch were claimed before the answer.
      // The next pending row, if any, was queued while handling that answer.
      const next = !r.unpaired && both(db => db.db.prepare(`SELECT attempt_id, payload_json FROM outbox
        WHERE instance_id = ? AND status = 'Pending' AND kind = ? ORDER BY attempt_id LIMIT 1`)
        .get(id, claim.kind));
      return { ...label(r), attemptId: claim.attemptId, claimGen: claim.claimGen, ...values,
        nextState: step.state.tag, trace: actual,
        ...(next && { next: { attemptId: next.attempt_id, issued: JSON.parse(next.payload_json)[r.payloadKey] } }) };
    }
  } finally { other?.close(); store.close(); }
}

function accepted(pair, r, trace, values, result) {
  if (result.replays >= bounds.replays) return;
  result.replays++;
  r.attempted = true;
  try { return replay(pair, r, trace, values); }
  catch (error) {
    if (!(error instanceof ContractError)) throw error;
    r.rejected = true;
  }
}

// Preserve one confirmed close even if no contrast appears. A later pair
// may not involve that first value. Cache a bounded selection of traces
// and check both in SQLite before reporting such a pair.
function observe(pair, r, trace, values, result) {
  if (!r.examples) {
    const witness = accepted(pair, r, trace, values, result);
    if (!witness) return false;
    r.examples = [{ values, witness }];
    r.index = result.observations.push(witness) - 1;
    return false;
  }
  if (r.examples.some(e => sameValue(e.values, values))) return false;
  const prior = r.examples.find(e => fixed(e.values, values));
  if (!prior) {
    if (r.examples.length < bounds.historiesPerSite) r.examples.push({ values, trace });
    return false;
  }
  prior.witness ??= accepted(pair, r, prior.trace, prior.values, result);
  if (!prior.witness) {
    r.examples.splice(r.examples.indexOf(prior), 1);
    return false;
  }
  const other = accepted(pair, r, trace, values, result);
  if (!other) return false;
  const held = fixed(prior.witness, other);
  requireThat(held, "The observed difference changed in SQLite");
  result.observations[r.index] = { ...prior.witness, contrast: { fixed: held, other } };
  return true;
}

async function search(compiler, file, pending, result) {
  const source = await program(compiler, file);
  requireThat(!source.machine.local, "Local calls need a peer");
  const built = await compile(compiler, file, undefined, { observeReleases: true });
  requireThat(source.info.digest === built.digest, "Build changed during release replay");
  const name = Object.keys(built.bindings).find(k => k.endsWith("Machine") && built.bindings[k]?.name === source.machine.name);
  const pair = { plain: built.bindings[name], observed: built.observed[name], closes: built.observed.$releases };
  requireThat(pair.plain && pair.observed && Array.isArray(pair.closes), "Missing close observer");
  const p = { ...source, machine: pair.observed };
  const queue = [{ trace: [] }], seen = new Set(), truncated = new Set();
  for (const { frame, trace } of queue) {
    const seeds = frame ? actions([p], [frame], bounds, truncated) : starts([p], bounds);
    for (const input of seeds) {
      if (result.tried >= bounds.limit || result.replays >= bounds.replays) return "Sample limit reached";
      result.tried++;
      // No synthetic crash or expiry. Those require a different environment.
      if (/::(UncertainCrash|Expired)$/.test(input.event?.kind)) continue;
      try {
        pair.closes.length = 0;
        const next = advance(p, frame, input);
        if (!next.frame) continue;
        const event = input.event;
        if (event?.attemptId !== undefined) {
          const closes = pair.closes.splice(0);
          const request = frame.pending.find(c => c.attemptId === event.attemptId);
          for (const r of pending) {
            const values = comparison(r, frame.state, event, request, closes);
            if (!values) continue;
            r.compared = true;
            if (r.unpaired) {
              if (!observe(pair, r, [...trace, input], values, result)) continue;
            } else {
              if (values.issued === values.closed) continue;
              const witness = accepted(pair, r, [...trace, input], values, result);
              if (!witness) continue;
              result.witnesses.push(witness);
            }
            pending.delete(r);
            if (!pending.size) return;
          }
        }
        if (next.observation.done || trace.length >= bounds.depth) continue;
        const key = JSON.stringify(next.frame);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ frame: next.frame, trace: [...trace, input] });
      } catch (error) {
        if (!(error instanceof ArithmeticError || error instanceof ProtocolError ||
              error instanceof RefinementError || error instanceof ContractError)) throw error;
      }
    }
  }
  return "Search exhausted its sampled inputs";
}

function uncovered(r, reason) {
  const note = r.rejected ? "An executable guard rejected a replay."
    : r.attempted ? "No matching close committed in both runs."
    : r.compared ? "The sampled closes had equal values."
    : "No sampled decision reached a comparable close here.";
  return note + " " + reason;
}

export async function releaseWitnesses(compiler, file, report) {
  const result = { status: "sampled", bounds, tried: 0, replays: 0, witnesses: [], observations: [], uncovered: [],
    scope: "Synthetic inputs and replies. Each witness pairs the ordinary SQLite claim with the handle at an executed close in an observed build. Both builds must accept the same steps with executable guards. Observations without a selected field compare whole request bodies and handles at one site. Absence of a contrast proves nothing. No recipient or business rule is checked." };
  const pending = new Set();
  for (const r of rows(report)) {
    if (!r.unique) result.uncovered.push({ ...label(r), reason: "Missing or ambiguous close location" });
    else if (pending.size >= bounds.replays) result.uncovered.push({ ...label(r), reason: "Candidate limit reached" });
    else pending.add(r);
  }
  if (pending.size) {
    let reason, failure;
    try { reason = await search(compiler, file, pending, result); }
    catch (error) { failure = "Replay unavailable. " + error.message.slice(0, 160); }
    for (const r of pending) {
      if (!r.examples || failure) result.uncovered.push({ ...label(r), reason: failure ?? uncovered(r, reason) });
    }
  }
  if (result.uncovered.length) result.status = "uncovered";
  else if (!result.witnesses.length && !result.observations.length) result.status = "not-applicable";
  return result;
}

export function printReleaseRisks(report, result) {
  const risks = rows(report);
  if (!risks.length) return;
  if (risks.some(r => !r.unpaired)) console.log("  Check whether the request and closed job should match. No identity key was declared for these replies.");
  const value = v => JSON.stringify(v)?.slice(0, 80) ?? "(missing)";
  for (const r of risks.slice(0, 4)) {
    const atSite = w => w.reply === r.reply && w.state === r.state && w.closeLine === r.closeLine && w.closeOrdinal === r.closeOrdinal;
    const location = "L" + r.closeLine + "#" + r.closeOrdinal;
    if (r.unpaired) {
      console.log("   ", r.reply, "in", r.state, location, "has no established field pairing.");
      const sample = result?.observations?.find(atSite);
      if (!sample) console.log("     ", result?.uncovered.find(atSite)?.reason ?? "No observed close.");
      else {
        console.log("      SQLite attempt", sample.attemptId, "sent", value(sample.request) + ". Closed", r.resource, value(sample.handle));
        if (sample.contrast) {
          const { fixed, other } = sample.contrast;
          if (fixed === "request") console.log("      Same request body, different closed value", value(other.handle));
          else console.log("      Same closed value, different request body", value(other.request));
        }
      }
      continue;
    }
    const via = r.viaStay ? " after stay L" + r.viaStay : "";
    console.log("   ", r.sendEvent, "L" + r.sendLine, "uses", r.requestSource.slice(0, 80), "for request." + r.argument + ".",
      r.reply, "in", r.state, location + via, "has a close for", r.resource + "." + r.field, "from", r.handleSource.slice(0, 80));
    const matches = w => atSite(w) && w.field === r.field && w.argument === r.argument;
    const w = result?.witnesses.find(matches);
    if (!w) {
      const gap = result?.uncovered.find(matches);
      if (gap) console.log("     ", gap.reason);
      continue;
    }
    console.log("      SQLite sample", w.trace.map(t => t.event?.kind ?? "start").join(" → ") + ".",
      "Attempt", w.attemptId, "sent", value(w.issued) + ".", r.savedPath ? "Saved" : "Closed", r.resource + "." + r.field, "was", value(w.closed) + ".",
      w.next ? "Queued " + value(w.next.issued) + " next." : "");
  }
  if (risks.length > 4) console.log("   ", risks.length - 4, "more comparisons in --json");
  if (result?.uncovered.length) console.log("   ", result.uncovered.length, "without the requested replay evidence. See --json.");
}
