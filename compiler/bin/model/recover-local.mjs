// Pair only compiler-declared ports. No example files, provider code,
// executable JavaScript companions or application-specific names.
import { readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { hash, option, requireThat, same } from "./load.mjs";
import { distinct } from "./sample-values.mjs";

export class Unsupported extends Error {}

function matches(a, b) {
  const x = a.local, y = b?.local;
  return y && a.name !== b.name && x.role !== y.role &&
    x.operation === y.operation && x.reply === y.reply && x.signature === y.signature;
}

function metadata({ machine, digest, file }) {
  return { file, program: machine.name, version: machine.version, compiled: digest };
}

// Compile only the selected pair again during discovery and replay. Bind
// both complete generated programs, including their imported declarations.
export async function pair(entry, peerFile, compile) {
  const port = entry.machine.local;
  if (!port) {
    if (peerFile !== undefined) throw new Unsupported("This program has no local port for --peer");
    return entry;
  }
  const gaps = [], peers = [];
  if (peerFile !== undefined) {
    if (!peerFile.endsWith(".gamma")) throw new Unsupported("Select --peer <file.gamma>");
    const peer = await compile(peerFile);
    if (!matches(entry.machine, peer?.machine))
      throw new Unsupported("Expected the opposite role and the same local interface for " + port.operation);
    peers.push(peer);
  } else {
    const folder = dirname(entry.file);
    const files = readdirSync(folder, { withFileTypes: true })
      .filter(f => f.isFile() && f.name.endsWith(".gamma"))
      .map(f => join(folder, f.name)).filter(f => resolve(f) !== resolve(entry.file)).sort();
    if (files.length > 16) throw new Unsupported("Over 16 adjacent Gamma sources. Select --peer <file.gamma>");
    for (const file of files) {
      let peer;
      try { peer = await compile(file); }
      catch { gaps.push("Could not inspect " + file); continue; }
      if (matches(entry.machine, peer?.machine)) peers.push(peer);
    }
    if (!peers.length) throw new Unsupported("No matching local peer for " + port.operation +
      ". Put the other machine alongside this file or use --peer <file.gamma>");
    peers.sort((a, b) => b.machine.version - a.machine.version);
    if (new Set(peers.map(p => p.machine.name)).size !== 1 ||
        new Set(peers.map(p => p.machine.version)).size !== peers.length)
      throw new Unsupported("Multiple matching peers for " + port.operation + ". Select --peer from " +
        peers.map(p => p.file).join(", "));
    for (const other of peers.slice(1))
      gaps.push("Also matched " + other.machine.name + " v" + other.machine.version + ". Test separately with --peer " + other.file);
  }
  const [peer] = peers;
  const [task, writer] = port.role === "task" ? [entry, peer] : [peer, entry];
  const local = { operation: port.operation, reply: port.reply, task: metadata(task), writer: metadata(writer),
    selection: peerFile !== undefined ? "explicit" : peers.length === 1 ? "unique" : "latest version" };
  return { ...task, writer, peerFile: peer.file, local, gaps,
    digest: hash(JSON.stringify([task.digest, writer.digest])) };
}

export function contains(value, part) {
  return same(value, part) || (value !== null && typeof value === "object" &&
    Object.values(value).some(child => contains(child, part)));
}

// Reuse typed request data even when the name of the response field
// differs. One edit at a time also tries equality *within* a response.
export function* echoes(values, generated, subject) {
  function scalars(value) {
    return value && typeof value === "object" ? Object.values(value).flatMap(scalars) : [value];
  }
  // Prefer varying a decision bit over changing a single echoed identifier.
  const [first] = values;
  if (first && typeof first === "object" && !Array.isArray(first)) {
    yield first;
    for (const [name, v] of Object.entries(first).slice(0, 12)) {
      if (typeof v === "boolean") yield { ...first, [name]: !v };
    }
  }
  yield* values;
  for (const value of generated) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const choices = distinct([subject, ...scalars(subject), ...scalars(value)]).slice(0, 24);
    for (const [name, v] of Object.entries(value).slice(0, 12)) {
      if (name === "tag") continue;
      for (const choice of choices) {
        if (typeof choice === typeof v && !same(choice, v)) yield { ...value, [name]: choice };
      }
    }
  }
}

export function bind(p, store, caller, verify) {
  const { operation, reply } = p.local;
  const { db } = store;
  const queue = store.linkWriter(p.machine, p.writer.machine, verify);
  const active = db.prepare("SELECT * FROM local_calls WHERE answer_json IS NULL ORDER BY seq");
  const calls = db.prepare("SELECT * FROM local_calls ORDER BY seq");
  function waiting() {
    const rows = active.all();
    requireThat(rows.length <= 1, "Found multiple waits for one caller");
    return rows[0];
  }
  function request(batch) {
    const row = waiting();
    requireThat(row && row.batch === batch, "Writer does not own the queued subject");
    return { operation, head: JSON.parse(row.subject_json), tail: option() };
  }
  function snapshot(state) {
    const pending = waiting()?.batch;
    requireThat(same(store.listActiveInstanceIds(p.writer.machine.name), pending ? [pending] : []),
      "The active Writer and the waiting batch disagree");
    return calls.all().map(row => {
      const { seq, attempt_id: attemptId, batch, wait_tag: wait } = row;
      const answered = row.answer_json !== null;
      requireThat(row.caller === caller && row.operation === operation &&
        (answered ? batch !== null : state.tag === wait), "Local queue disagrees with the caller");
      const writer = batch === null ? undefined : store.getState(batch);
      if (batch !== null) {
        requireThat(writer && p.writer.machine.terminalTags.has(writer.state.tag) === answered,
          "Local queue disagrees with Writer completion");
      }
      return { seq, operation, caller, attemptId, wait, subject: JSON.parse(row.subject_json),
        batch, writer, answer: answered ? JSON.parse(row.answer_json) : null };
    });
  }
  function validate(round, subject, evidence) {
    const call = round?.calls[0];
    if (!call || round.calls.length !== 1 || call.claim.instanceId === caller ||
        !contains(call.claim.payload, subject) || !same(call.reply.value, evidence)) {
      throw new Unsupported("The local verifier can only sample a direct echo from a single Writer request containing the queued subject");
    }
    requireThat(!round.verified && same(subject, request(call.claim.instanceId).head),
      "Expected the original batch head once");
    return { subject, evidence };
  }
  function committed(batch, verified, steps) {
    const resumed = steps.filter(s => s.instanceId === caller && s.event === reply).length;
    if (!verified) {
      requireThat(!resumed && waiting()?.batch === batch, "Writer advanced a caller without checking evidence");
      return;
    }
    const { subject, evidence } = verified;
    const row = db.prepare("SELECT * FROM local_calls WHERE batch = ?").get(batch);
    requireThat(row?.caller === caller && same(JSON.parse(row.subject_json), subject) &&
      same(JSON.parse(row.answer_json), evidence) && resumed === 1,
      "Local answer was not recorded and delivered once to its caller");
  }
  return { flush: () => queue.flush(), waiting, request, snapshot, validate, committed };
}
