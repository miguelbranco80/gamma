// Companion to the one-caller search. Never insert these cuts into its
// cases array. An interrupted Writer can own two different live waits.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { batchPlan, bounds } from "./batch-plan.mjs";
import { fingerprint, probeBatch } from "./batch-probe.mjs";
import { hash, json, requireThat, same } from "./load.mjs";
import { ordinary } from "./recurrence-store.mjs";
import { load, Unsupported } from "./recovery.mjs";

const worker = fileURLToPath(new URL("./batch-worker.mjs", import.meta.url));
const serial = value => JSON.parse(JSON.stringify(value));

// Open the dead worker's file read-only before a store constructor,
// rebind or recovery hook can repair a missing commit.
function cold(path, plan, { slot, cut, claim, image }) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT caller, answer_json, ver, is_terminal FROM local_calls
      JOIN envelopes ON id = caller ORDER BY seq`).all();
    const answered = rows.filter(r => r.answer_json !== null).length;
    const after = cut === "committed";
    requireThat(rows.length === 2 && answered === slot + Number(after) && rows.every((r, i) => {
      const c = plan.callers[i];
      return r.caller === c.id && r.ver === c.path.length + Number(i < answered) &&
        r.is_terminal === Number(i < answered) &&
        (i < answered ? same(JSON.parse(r.answer_json), c.answer) : r.answer_json === null);
    }), "Cold ticket and local answer did not commit together");
    const row = db.prepare("SELECT status, claim_gen FROM outbox WHERE instance_id=? AND attempt_id=?")
      .get(claim.instanceId, claim.attemptId);
    const reopened = fingerprint(db);
    requireThat(reopened === image && row?.status === (after ? "Settled" : "Dispatched") &&
      row.claim_gen === claim.claimGen, "Cold Writer read or SQLite image changed");
    return { reopened, answered, versions: rows.map(r => r.ver), read: row.status };
  } finally { db.close(); }
}

async function trial(job, p, plan, normal, expected) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-batch-"));
  const { cut, slot, claim } = expected;
  try {
    const child = spawnSync(process.execPath, [worker], { timeout: 5000, encoding: "utf8",
      input: JSON.stringify({ ...job, dir, cut, slot }) });
    if (child.error) throw new Unsupported(child.error.message);
    requireThat(child.signal === "SIGKILL", child.stderr.trim() || "Expected the worker to be killed");
    const saved = json(join(dir, "checkpoint.json"));
    requireThat(same(saved, serial(expected)), "Worker did not reproduce the selected transaction");
    const path = join(dir, "batch.sqlite");
    const observed = cold(path, plan, saved);
    const actual = await probeBatch(p, plan, path, undefined, saved);
    // Only an interrupted read gets a fresh generation. Keep every other
    // reply, subject, issued command, state and ticket identity fixed.
    const trace = serial(normal.trace);
    const [handled, extra] = trace.filter(t => t.instanceId === plan.batch && t.replyTo?.attemptId === claim.attemptId);
    requireThat(handled && !extra && handled.replyTo.claimGen === claim.claimGen, "No unique read to recover");
    if (cut !== "committed") handled.replyTo.claimGen++;
    const next = claim.attemptId + Number(cut === "committed");
    requireThat(same(serial(actual.trace), trace) && same(actual.tickets, normal.tickets) && actual.stale &&
      same(actual.routes, normal.routes.filter(r => r.attemptId >= next)),
      "Recovered decisions or ticket results differ from the uninterrupted run");
    return { cut, slot, caller: plan.callers[slot].id, attemptId: claim.attemptId, generation: handled.replyTo.claimGen,
      staleRejected: true, staged: saved.staged, ...observed };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function batchRecovery(compiler, recovery) {
  if (!recovery?.local) return;
  const { local, compiled } = recovery;
  const report = { status: "unverified", compiled, bounds, cases: [],
    scope: "Two simultaneous callers, one FIFO batch. Kill at verification, nested resumption and commit for each local answer.",
    limits: "One owner at time zero. Writer commands carry the whole head and optionally the exact tail. Synthetic read replies can disagree with earlier remote effects. No service, power loss or other schedules tested." };
  try {
    requireThat(recovery.status === "sampled", "Missing baseline recovery");
    const pair = await load(compiler, local.task.file, false, local.writer.file);
    requireThat(compiled === pair.digest && pair.local.operation === local.operation && pair.local.reply === local.reply &&
      same(pair.local.task, local.task) && same(pair.local.writer, local.writer),
      "Local participants differ from baseline recovery");
    const p = await ordinary(compiler, pair);
    const plan = await batchPlan(p);
    const digest = hash(JSON.stringify(plan));
    Object.assign(report, { batch: plan.batch, digest, search: plan.stats });
    const points = [];
    const normal = await probeBatch(p, plan, ":memory:", marker => points.push(marker));
    requireThat(same(points.map(m => [m.slot, m.cut]), [0, 1].flatMap(i =>
      ["verifying", "resuming", "committed"].map(cut => [i, cut]))), "Expected three checkpoints per ticket");
    report.overlap = normal.overlap;
    report.routes = normal.routes;
    report.trace = normal.trace;
    report.tickets = normal.tickets.map((t, i) => {
      const { path, wait, answer } = plan.callers[i];
      const { claim } = points[3*i];
      const writerWrites = normal.routes.filter(r => !r.readonly && r.callers.includes(t.id) &&
        r.attemptId < claim.attemptId).map(r => r.attemptId);
      return { ...t, args: path[0].input.init, wait, answer, claim, writerWrites };
    });
    // An earlier receipt may exist. Do not assume that a current write
    // is required, or that the synthetic reply proves one happened.
    const missing = report.tickets.filter(t => !t.writerWrites.length);
    if (missing.length === 1) report.writeGap = { caller: missing[0].id,
      detail: "Only the other subject appeared in a Writer write before its answer. Both received synthetic replies." };
    const job = { compiler, local, compiled, digest };
    for (const point of points) report.cases.push(await trial(job, p, plan, normal, point));
    report.status = "sampled";
  } catch (error) {
    report.error = error.message;
    if (error.observed) report.observed = error.observed;
    if (report.digest && !(error instanceof Unsupported)) report.status = "failed";
  }
  return report;
}
