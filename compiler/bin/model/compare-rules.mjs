// Runtime enforcement on fresh generated decisions. All predicates come
// from the compiled program. This model has no owner, queue or adapter.
import { ContractError } from "../../../runtime/src/index.ts";
import { requireThat } from "./load.mjs";
import { program } from "./upgrade-store.mjs";

export async function enforcedProgram(compiler, file, prior) {
  // Discovery retains all guards and observes failed scalar equalities.
  // Reproduction loads an ordinary build and checks its digest.
  const p = await program(compiler, file, prior);
  const { machine, layout } = p;
  const rules = layout.rules ?? [];
  const rows = rules.map(({ name, operation, reply, line }) => ({
    name, operation, ...(reply && { reply }), line, accepted: 0, rejected: 0,
  }));
  const byError = new Map(rules.map((rule, i) => [new ContractError(rule).message, rows[i]]));
  requireThat(byError.size === rows.length, "Ambiguous runtime rule labels");

  function incoming(event, pending, waiting, context) {
    if (!event?.kind.includes("::")) return;
    const [operation, tag] = event.kind.split("::");
    const reply = { tag, value: event.payload };
    if (event.kind === machine.local?.reply) {
      requireThat(waiting?.operation === operation && event.attemptId === undefined &&
        event.claimGen === undefined && event.timerId === undefined,
        "Missing local caller subject for " + event.kind);
      machine.protocol.exchange(operation, waiting.subject, context, reply);
      return;
    }
    // The decision model allocates distinct attempts with generation 1.
    // Use the pending payload, never an ID or a copy supplied by a reply.
    const cmd = pending.find(c => c.attemptId === event.attemptId);
    requireThat(cmd?.kind === operation && event.claimGen === 1 && event.timerId === undefined,
      "Missing corresponding pending request for " + event.kind);
    machine.protocol.exchange(operation, cmd.payload, context, reply);
  }

  // Count accepted boundaries in completed decisions, not internal calls
  // to revalidate a command again at dispatch and at reply retirement.
  function accepted(input, step) {
    for (const row of rows) {
      if (row.reply) {
        if (input?.kind === row.operation + "::" + row.reply) row.accepted++;
      } else {
        for (const cmd of step.outboxCmds) if (cmd.kind === row.operation) row.accepted++;
        for (const cmd of step.emits) if (cmd.kind === row.operation) row.accepted++;
        for (const item of step.transfers ?? []) if (item.operation === row.operation) row.accepted++;
      }
    }
  }

  function failure(error) {
    if (!(error instanceof ContractError)) return;
    const row = byError.get(error.message);
    requireThat(row, "Could not identify the rejecting runtime rule");
    row.rejected++;
    const { name, line, operation, reply } = row;
    return { error: error.name, name, line, operation, ...(reply && { reply }) };
  }

  return {
    ...p, key: p.key ?? null, info: { ...p.info, ignoredEnforcements: 0 },
    checks: { rows, incoming, accepted, failure },
  };
}

export function supported(pair) {
  for (const { machine, layout } of pair) {
    requireThat(machine.local?.role !== "writer" && !layout.rules?.some(rule => rule.from),
      "Enforced comparison needs the real local worker queue and its prefix. Compare the caller or test the bound pair.");
  }
}

// Rejection is observable independently of diagnostic names and line
// numbers. Two rejections have no successor. Keep exploring other inputs.
export function decision(a, b) {
  if (a.guard && b.guard) return { blocked: true };
  const other = a.guard ? b : a;
  requireThat(!other.error, "Both decisions failed during enforced comparison");
  const accepted = other.observation.accepted ? "accepted" : "invalid input";
  const guard = a.guard ?? b.guard;
  return {
    change: {
      path: "enforcement", operation: guard.operation,
      before: a.guard ?? accepted, after: b.guard ?? accepted,
    },
  };
}
