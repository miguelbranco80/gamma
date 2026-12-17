// Trace observer for the generated crash experiment. This checks whole
// wire values, including lists, variants, and opaque computed strings.
// It trusts the issuing decision and the instrumentation. Source equations
// are checked separately against the original arguments by outgoing-recovery.
import { methodOf, requireThat, same } from "./load.mjs";

const key = (id, n) => JSON.stringify([id ?? "sample", n]);
const counts = () => ({ before:0, after:0 });

export function checkBodies(cases) {
  const result = {
    status:"unobserved", observations:{ outbox:counts(), local:counts(), adapter:counts(), recipient:counts() },
    scope:"Generated payloads, active SQLite rows, local subjects, adapter claims and simulated recipient records. Counts include repeated snapshots. The store check also inspects inactive rows.",
    limits:"Sampled schedules. Excludes forced copies and separately simulated delayed arrivals. Neither the source's intent nor a live provider is checked.",
  };

  function branch(previous) {
    const requests = new Map(previous?.requests), calls = new Map(previous?.calls);
    const delivered = new Set(previous?.delivered);
    // A program write always reaches the ordinary mock once per adapter
    // invocation. It reaches the exact-body mock once per method and body.
    const expected = (previous?.expected ?? []).map(r => ({ ...r }));
    return { requests, calls, delivered, expected };
  }

  function inspect(state, image, steps, place, interrupted) {
    const { requests, calls, delivered, expected } = state;
    const phase = place.outcomeIndex === undefined ? "before" : "after";
    const count = where => result.observations[where][phase]++;
    const mismatch = (boundary,kind,detail) => {
      result.status = "disagreement";
      result.firstMismatch ??= { boundary,kind,...place,...detail };
    };
    const difference = (where,kind,expected,actual,detail) => {
      count(where);
      if (!same(expected,actual)) mismatch(where,kind,{ expected,actual,...detail });
    };
    function issue(map, id, cmd, field) {
      const k = key(id,cmd.attemptId);
      requireThat(!map.has(k) && Object.hasOwn(cmd,field), "Incomplete or repeated issuance " + k);
      map.set(k,cmd);
    }
    function handoff(id, claim, kind, stepIndex, pending) {
      const k = key(id,claim.attemptId), cmd = requests.get(k);
      requireThat(cmd?.kind === kind, "Unattributed delivery " + k);
      const token = JSON.stringify([k,claim.claimGen]);
      const detail = { instanceId:id, attemptId:claim.attemptId, stepIndex };
      // A worker killed after the commit records both the dispatch and
      // its interrupted claim. Count a matching generation just once.
      if (pending && delivered.has(token) && same(cmd.payload, claim.payload)) return;
      difference("adapter",kind,cmd.payload,claim.payload,detail);
      if (delivered.has(token)) mismatch("adapter",kind,{ ...detail, reason:"Generation delivered twice" });
      delivered.add(token);
      if (pending || cmd.readonly) return; // the interrupted claim alone says nothing about a commit
      const method = methodOf(kind);
      const row = expected.find(r => r.kind === method && same(r.payload,cmd.payload));
      if (claim.repeat !== !!row)
        mismatch("recipient", kind, { ...detail, reason:"Unexpected duplicate decision", expected:!!row, actual:claim.repeat });
      if (row) row.ordinary++;
      else expected.push({ kind:method, payload:cmd.payload, ordinary:1, idempotent:1 });
    }
    if (image.changedBody) mismatch("outbox",image.changedBody.kind,image.changedBody);
    for (const [i,t] of steps.entries()) {
      for (const cmd of t.issued ?? []) issue(requests,t.instanceId,cmd,"payload");
      for (const call of t.calls ?? []) issue(calls,t.instanceId,call,"subject");
      if (t.send) handoff(t.instanceId,t,t.send,i,false);
    }
    if (interrupted) handoff(interrupted.instanceId,interrupted,interrupted.kind,undefined,true);
    for (const w of image.work) {
      const cmd = requests.get(key(w.instanceId,w.attemptId));
      requireThat(cmd?.kind === w.kind, "Unattributed outbox row");
      difference("outbox",w.kind,cmd.payload,w.payload,{ instanceId:w.instanceId,attemptId:w.attemptId });
    }
    const remaining = new Map(calls);
    for (const job of image.local ?? []) {
      const k = key(job.caller,job.attemptId), cmd = remaining.get(k);
      if (cmd?.operation !== job.operation) {
        mismatch("local",job.operation,{ reason:"Unattributed queued subject" });
        continue;
      }
      remaining.delete(k);
      difference("local",job.operation,cmd.subject,job.subject,{ instanceId:job.caller,attemptId:job.attemptId });
    }
    for (const cmd of remaining.values()) mismatch("local",cmd.operation,{ reason:"Missing queued subject" });
    const found = [...image.writes];
    for (const want of expected) {
      count("recipient");
      const i = found.findIndex(x => same(want,x));
      if (i < 0) mismatch("recipient",want.kind,{ expected:want, actual:found.find(x => x.kind === want.kind) ?? null });
      else found.splice(i,1);
    }
    for (const extra of found) mismatch("recipient",extra.kind,{ expected:null,actual:extra });
  }

  for (const [caseIndex,c] of cases.entries()) {
    const prefix = branch();
    inspect(prefix,c.saved,c.prefix,{ caseIndex },c.interrupted);
    for (const [outcomeIndex,o] of c.recovery.outcomes.entries())
      inspect(branch(prefix),o,o.trace,{ caseIndex,outcomeIndex });
  }
  result.comparisons = Object.values(result.observations).reduce((n,r) => n + r.before + r.after,0);
  if (result.status === "unobserved" && result.comparisons) result.status = "sampled";
  return result;
}

export function requireSampledBodies(recovery) {
  const checked = checkBodies(recovery.cases);
  requireThat(same(checked,recovery.bodies),"Incomplete recovery body comparisons");
  requireThat(checked.status !== "unobserved","No request body reached a comparison during recovery.");
  requireThat(checked.status === "sampled","Recovery body mismatch at "+checked.firstMismatch?.boundary);
}
