// A whole handle is an object in the generated decision. Compare object
// identity only inside one decision. Across SQLite reads, follow its exact
// slot in an independently checked serialization of the committed state.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteGammaStore } from "../../../runtime/src/index.ts";
import { requireThat, same } from "./load.mjs";
import { fieldReads } from "./ownership-field.mjs";
import { observe } from "./ownership-probe.mjs";

function locate(root, object) {
  let seen, visits = 0;
  function visit(node, path) {
    requireThat(++visits <= 4096 && path.length <= 64, "Handle search limit");
    if (node === object) {
      requireThat(!seen, "Ambiguous handle location");
      seen = path;
    } else if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) visit(value, [...path, key]);
    }
  }
  visit(root, []);
  return seen;
}

export function follow(pair, site, records) {
  const last = records.at(-1);
  const { event, closes: [close] } = last;
  requireThat(last.closes.length === 1 && close.state === last.before.tag && same(close.event, event) &&
    close.handle && typeof close.handle === "object", "Expected a single observed handle");
  const sends = records.flatMap(({ step }, index) => step.outboxCmds
    .filter(cmd => cmd.attemptId === event.attemptId).map(command => ({ index, command })));
  requireThat(sends.length === 1, "Missing or ambiguous issuing decision");
  const [{ index: queued, command }] = sends;
  requireThat(queued < records.length - 1 && command.kind === event.kind.split("::")[0], "Wrong issuing route");
  const result = { queued, command, handle: close.handle, slots: [] };
  let item = close.handle;
  for (let i = records.length - 1; i > queued; i--) {
    const { before, event, step, closes } = records[i];
    requireThat(i === records.length - 1 || !step.entered, "An entry retired this attempt");
    const previous = records[i - 1].step.nextState;
    requireThat(same(previous, before), "The state changed across commits");
    const original = records[i].copies.get(item) ?? item;
    const path = locate(before, original);
    if (!path) {
      // A record update can also produce a fresh representation. This is
      // evidence about data flow, never authority over an external job.
      const introduced = { index: i, event: event.kind, received: !!locate(event.payload, original) };
      if (i < records.length - 1 && closes.length === 1) {
        const [c] = closes;
        introduced.alsoClosed = { reply: c.event.kind, attemptId: c.event.attemptId,
          state: c.state, line: c.line, ordinal: c.ordinal, handle: c.handle };
      }
      return { ...result, introduced };
    }
    result.slots.unshift(path);
    item = path.reduce((node, key) => node[key], previous);
    requireThat(same(item, close.handle), "The carried handle changed value");
  }
  return { ...result, ...fieldReads(pair, site, records, result) };
}

const id = "held";
const tables = ["envelopes", "outbox", "timers", "deferred_inbox", "consumed_events"];
export function confirm(pair, site, path, proposal, captureIssue = false) {
  const root = mkdtempSync(join(tmpdir(), "gamma-handle-"));
  const records = [], trace = [], claims = new Map();
  const { plain, closes } = pair;
  const watched = observe(pair, records);
  let now = 0, a, b, issue;
  const open = (name, bootId) => new SqliteGammaStore({
    dbPath: join(root, name + ".sqlite"), bootId, nowMs: () => now,
  });
  const both = fn => {
    const result = fn(a, plain);
    requireThat(same(result, fn(b, watched)), "The observer changed the SQLite execution");
    return result;
  };
  const check = () => tables.map(table =>
    both(db => db.db.prepare("SELECT * FROM " + table + " ORDER BY rowid").all()));
  const claimPending = () => {
    const batch = both((db, m) => db.claimPendingOutbox(id, now, m.protocol.command));
    for (const claim of batch) {
      requireThat(!claims.has(claim.attemptId), "Duplicate claim");
      claims.set(claim.attemptId, claim);
    }
  };
  // For a pair of histories the worker must already own the request
  // before the first intervening input. Include even the unrelated rows.
  const capture = i => {
    if (!captureIssue || i !== proposal.queued) return;
    claimPending();
    const claim = claims.get(proposal.command.attemptId);
    const state = both(db => db.getState(id)).state;
    requireThat(claim && both(db => db.ownsClaim(claim)) && same(state, path[i].step.nextState),
      "Different ownership checkpoint");
    issue = { atMs: now, trace: [...trace], claim, state, rows: check() };
  };
  try {
    closes.length = 0;
    a = open("ordinary", "start");
    b = open("observed", "start");
    const [initial] = path;
    both((db, m) => db.createInstance(m, id, initial.input.init));
    trace.push(initial.input);
    check();
    requireThat(records.length === 1 && same(records[0].step, initial.step), "Different initial decision");
    capture(0);
    for (const [i, { input, step }] of path.entries()) {
      if (!i) continue;
      const event = { ...input.event };
      if (event.attemptId !== undefined) {
        claimPending();
        const claim = claims.get(event.attemptId);
        requireThat(claim && claim.kind === event.kind.split("::")[0] && claim.claimGen === event.claimGen,
          "Wrong claim identity");
      }
      now = input.atMs;
      if (event.timerId !== undefined) {
        const timer = both(db => db.findDueTimers(id, now)).find(t => t.name === event.kind && t.dueAtMs === event.payload.at);
        requireThat(timer, "Different timer");
        event.timerId = timer.timerId;
      }
      if (i === path.length - 1) {
        check();
        a.close(); b.close();
        a = open("ordinary", "restart");
        b = open("observed", "restart");
        both((db, m) => db.upgrade(m));
        check();
        const expected = { ...proposal.command, instanceId: id, claimGen: event.claimGen,
          safeUntilMs: proposal.command.safeUntilMs ?? null };
        requireThat(same(claims.get(event.attemptId), expected), "Original claim differs from proposed request");
      }
      const delivered = both((db, m) => db.dispatchEvent(m, id, event));
      requireThat(delivered.accepted && !delivered.deferred && !delivered.duplicate, "The input did not commit once");
      check();
      const saved = records.at(-1);
      requireThat(records.length === i + 1 && same(saved.step, step) && same(saved.event, event) &&
        same(saved.closes, path[i].closes) && same(both(db => db.getState(id)).state, saved.step.nextState),
        "Committed history differed from the planned steps");
      trace.push({ atMs: now, event });
      capture(i);
    }
    const final = trace.at(-1).event;
    const row = both(db => db.db.prepare("SELECT * FROM outbox WHERE instance_id = ? AND attempt_id = ?")
      .get(id, final.attemptId));
    requireThat(row.status === "Settled" && row.claim_gen === final.claimGen &&
      row.kind === proposal.command.kind && same(JSON.parse(row.payload_json), proposal.command.payload),
      "The original attempt did not settle");
    const actual = follow(pair, site, records);
    requireThat(same(actual, proposal), "Different handle provenance on replay");
    return { ...actual, trace, restarted: true, claimGen: final.claimGen, nextState: records.at(-1).step.nextState.tag,
      ...(issue && { issue }) };
  } finally {
    a?.close(); b?.close();
    rmSync(root, { recursive: true, force: true });
  }
}
