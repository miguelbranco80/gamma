// Compare existing recovery observations with operation-wide equations.
// The start is the input supplied to this crash case. Do not recover it
// from the current state, the persisted command or the adapter's claim.
import { inspectFact, observed } from "./invariant-samples.mjs";
import { hash, methodOf, requireThat, same } from "./load.mjs";
import { outgoingMessages } from "./outgoing-text.mjs";

export function checkOriginal(recovery,c) {
  // Extra examples have their own independently recorded start. Even
  // another valid start from this run cannot substitute for that one.
  requireThat([c.fromReply,c.fromCaller,c.fromFifo].filter(x=>x!==undefined).length<=1,
    "Ambiguous original recovery input");
  if (c.fromFifo!==undefined || c.recovery?.outcomes?.some(o=>o.fifo)) {
    const start=recovery.discovery?.bufferedReads?.find(a=>a.id===c.fromFifo);
    requireThat(start && c.cut==="read-in-flight" && c.saved.buffered===2 && same(start.args,c.args) &&
      same(start.earlier,c.prefix.filter(t=>t.input).map(t=>t.input)),
      "Missing the original buffered read inputs");
    return;
  }
  const original = c.fromCaller!==undefined ?
    recovery.discovery?.callerPaths?.starts?.some(a => a.id===c.fromCaller && same(a.args,c.args)) :
    c.fromReply!==undefined ?
    recovery.discovery?.replyPaths?.starts?.some(a => a.id===c.fromReply && same(a.args,c.args)) :
    recovery.arguments.some(a => same(a,c.args));
  requireThat(original, "Missing the original recovery input");
}

export function recoveryRole(proof, recovery) {
  const { compiled, local, program } = recovery;
  requireThat(typeof proof.digest === "string" && proof.digest.length === 64, "Missing source build digest");
  if (!local) {
    requireThat(proof.digest === compiled, "Recovery and source equations refer to different builds");
    return "single";
  }
  requireThat(compiled === hash(JSON.stringify([local.task.compiled, local.writer.compiled])),
    "Recovery pair does not match the recorded builds");
  const role = ["task", "writer"].find(k => local[k].compiled === proof.digest && local[k].program === program);
  requireThat(role, "Recovery did not use the selected program");
  return role;
}

const counts = () => ({ before: 0, after: 0 });
const independent = k => k === undefined || k.startsWith("start.") || k.startsWith("sent.");

// No paths across reports or cases are joined. After a kill, there can
// be many different outcomes, each starting from the same cold image.
function audit(proof, recovery, rows) {
  const role = recoveryRole(proof, recovery);
  const { local, program } = recovery;
  const primary = recovery.cases.find(c => c.cut === "created")?.instanceId;
  if (local) requireThat(typeof primary === "string", "Missing original caller identity");
  requireThat(proof.outgoing.proof.requires === proof.proof.digest, "Different source induction certificate");
  const rules = new Map(rows.map(r => [r.operation, r.facts]));
  const routes = new Set(proof.requests.map(r => r.operation));
  const lanes = new Set([...routes].filter(op => methodOf(op) !== op).map(methodOf));
  const observedOps = new Set(), noRule = new Set();
  const observations = { outbox: counts(), local: counts(), adapter: counts(), recipient: counts() };
  const result = {
    status: "unobserved", role, digest: proof.digest, equations: proof.outgoing.proof.digest,
    observations, comparisons: 0, mismatches: 0, unattributed: 0,
    scope: "Active outbox rows and local calls at checkpoints and recovery leaves, observed adapter arguments and unambiguous sample recipient records.",
    limits: [
      "Repeated observations count separately. Includes only operation-wide equations in the selected program.",
      "Some requests leave the outbox between snapshots. Excludes forced copies, delayed arrivals and recipient rows shared across lanes or paired programs.",
      "The check trusts the recorded sample inputs and Writer assignments. It cannot establish delivery, external effects or correctness of a source change.",
    ],
  };
  function compare(boundary, item, location, image, args) {
    const operation = item.kind;
    // The simulated recipient records a method and a body. A shared
    // method need not identify either a lane or a participant.
    if (boundary === "recipient" && (local || lanes.has(operation))) { result.unattributed++; return; }
    if (local) {
      requireThat(item.machine === local.task.program || item.machine === local.writer.program, "Unknown sample participant");
      if (item.machine !== program) return;
    }
    requireThat(routes.has(operation), "Unknown request route in recovery");
    const fs = rules.get(operation);
    if (!fs) { noRule.add(operation); return; }
    let start = args;
    if (role === "task") requireThat(item.instanceId === primary, "Different task instance in recovery");
    if (role === "writer") {
      // The single-caller recovery harness binds one subject per batch.
      // Use the recorded assignment, never the Writer request's payload.
      const calls = image.local.filter(c => c.batch === item.instanceId && c.caller === primary);
      if (calls.length !== 1 || !item.instanceId) { result.unattributed++; return; }
      start = { batch: item.instanceId, head: calls[0].subject, tail: { tag: "None" } };
    }
    const vars = { start, sent: item.payload, local: boundary === "local" };
    observations[boundary][location.outcomeIndex === undefined ? "before" : "after"]++;
    observedOps.add(operation);
    for (const f of fs) {
      requireThat(++result.comparisons <= 1_000_000, "Recovery equation budget exceeded");
      requireThat([f.a, f.plus, f.b].every(independent), "Equation depends on a particular handler");
      for (const k of [f.a, f.plus, f.b]) if (k?.startsWith("start.")) {
        requireThat(observed(vars,k) !== undefined, "Missing independent start field " + k);
      }
      const miss = inspectFact(vars, f);
      if (!miss) continue;
      result.mismatches++;
      result.firstMismatch ??= { ...location, boundary, operation, attemptId: item.attemptId, claimGen: item.claimGen,
        instanceId: item.instanceId, ...miss };
    }
  }
  function inspect(c, image, trace, location) {
    const check = (boundary, item, where) => compare(boundary, item, { ...location, ...where }, image, c.args);
    for (const [workIndex, work] of image.work.entries()) check("outbox", work, { workIndex });
    if (role === "task") for (const [callIndex, call] of image.local.entries()) {
      check("local", { machine: program, instanceId: call.caller, kind: call.operation,
        attemptId: call.attemptId, payload: call.subject }, { callIndex });
    }
    for (const [stepIndex, step] of trace.entries()) {
      if (step.send) check("adapter", { ...step, kind: step.send }, { stepIndex });
    }
    const claim = c.interrupted;
    // The worker can die inside execSend before appending a trace row.
    if (claim && location.outcomeIndex === undefined && !trace.some(s => s.send === claim.kind &&
        s.attemptId === claim.attemptId && s.claimGen === claim.claimGen &&
        (!local || s.instanceId === claim.instanceId) && same(s.payload, claim.payload))) {
      check("adapter", { ...claim, machine: c.machine }, { interrupted: true });
    }
    for (const [writeIndex, row] of image.writes.entries()) check("recipient", row, { writeIndex });
  }
  for (const [caseIndex, c] of recovery.cases.entries()) {
    checkOriginal(recovery,c);
    inspect(c, c.saved, c.prefix, { caseIndex });
    for (const [outcomeIndex,o] of c.recovery.outcomes.entries()) {
      inspect(c, o, o.trace, { caseIndex, outcomeIndex });
    }
  }
  result.noRule = [...noRule];
  result.notObserved = [...rules.keys()].filter(op => !observedOps.has(op));
  if (result.comparisons) result.status = result.mismatches ? "disagreement" : "sampled";
  return result;
}

export function recoveryEquations(proof, recovery) {
  // A completed sample can refute both the decision-to-store comparison
  // and an independently inferred source equation. Keep both findings.
  const complete = recovery?.status === "sampled" ||
    (recovery?.status === "failed" && recovery.bodies?.status === "disagreement");
  if (!complete || proof?.status !== "proved" || proof.outgoing?.status !== "analyzed") return;
  const rows = proof.outgoing.rows.filter(r => r.scope === "operation");
  if (!rows.length) return;
  try { return audit(proof, recovery, rows); }
  catch (error) { return { status: "unverified", error: error.message.slice(0,280) }; }
}

export function printRecoveryEquations(r, log = console.log) {
  if (!r) return;
  if (r.status === "unverified") { log("  Could not check recovery equations.", r.error); return; }
  if (r.status === "unobserved") { log("  No sample for the proved request equations."); return; }
  const first = r.firstMismatch;
  if (first) {
    const { fact, operation, caseIndex, outcomeIndex, boundary, left, other, right } = first;
    const [text] = outgoingMessages({ rows: [{ scope: "operation", operation, facts: [fact] }] });
    const where = outcomeIndex === undefined ? "before restart" : "after restart";
    const value = (k,v) => k + " was " + (JSON.stringify(v) ?? "absent").slice(0,75);
    const values = [value(fact.a,left), ...(fact.plus ? [value(fact.plus,other)] : []), value(fact.b,right)];
    log("  Recovery case", caseIndex + 1, "contradicted a request equation at the", boundary, where + ".");
    log("   ", text);
    log("   ", values.join(", "));
    return;
  }
  const entries = Object.entries(r.observations).filter(([,v]) => v.before + v.after)
    .map(([k,v]) => k + " " + (v.before + v.after));
  log("  Request equations matched sampled payloads ·", entries.join(", ") + ".");
  if (r.notObserved.length) log("  No sample for the equations on", r.notObserved.join(", ") + ".");
}
