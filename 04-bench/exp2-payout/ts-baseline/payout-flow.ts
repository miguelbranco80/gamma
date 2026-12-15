// Fair, idiomatic exhaustive TypeScript baseline for Experiment 2 (`PayoutFlow`).
// Uses strict discriminated unions, `assertNever`, exhaustive `v1 -> v2` migration,
// and the exact same `@gamma/runtime` transactional-outbox SQLite runner.

import {
  NONE,
  ok,
  err,
  RefinementError,
  type AttemptId,
  type EmitCmd,
  type InboundEvent,
  type MachineDefinition,
  type Option,
  type OutboxIntent,
  type Result,
  type StepResult,
  type TimerSpec,
} from "@gamma/runtime";

export interface BaselineApprovalToken {
  readonly req: string;
  readonly approver: string;
  readonly epoch: number;
}

export function verifyApprovalBaseline(
  req: string,
  who: string,
  sig: string,
  epoch: number,
): Result<BaselineApprovalToken, string> {
  const expected = `sig:${req}:${who}`;
  if (sig === expected && who !== "" && epoch > 0) {
    return ok({ req, approver: who, epoch });
  }
  return err("invalid_approval_signature");
}

export interface BudgetCheckHandle {
  readonly checkId: string;
}

export interface ComplianceCheckHandle {
  readonly checkId: string;
}

export type DrainTarget =
  | { readonly tag: "ToCancelled" }
  | { readonly tag: "ToRejected"; readonly value: string };

export interface PaymentV1 {
  readonly token: BaselineApprovalToken;
  readonly attempts: number;
  readonly safeUntil: number;
}

export interface PaymentV2 {
  readonly token: BaselineApprovalToken;
  readonly key: string;
  readonly attempts: number;
  readonly safeUntil: number;
}

export type PayoutStateV1 =
  | { readonly tag: "Checking"; readonly value: { readonly budget: Option<BudgetCheckHandle>; readonly compliance: Option<ComplianceCheckHandle> } }
  | { readonly tag: "Draining"; readonly value: { readonly budget: Option<BudgetCheckHandle>; readonly compliance: Option<ComplianceCheckHandle>; readonly target: DrainTarget } }
  | { readonly tag: "WaitingApproval" }
  | { readonly tag: "Paying"; readonly value: PaymentV1 }
  | { readonly tag: "Reconciling"; readonly value: PaymentV1 }
  | { readonly tag: "RetryWait"; readonly value: PaymentV1 }
  | { readonly tag: "Paid"; readonly value: string }
  | { readonly tag: "Rejected"; readonly value: string }
  | { readonly tag: "Cancelled" }
  | { readonly tag: "NeedsReconciliation" };

export type PayoutStateV2 =
  | { readonly tag: "Checking"; readonly value: { readonly budget: Option<BudgetCheckHandle>; readonly compliance: Option<ComplianceCheckHandle> } }
  | { readonly tag: "Draining"; readonly value: { readonly budget: Option<BudgetCheckHandle>; readonly compliance: Option<ComplianceCheckHandle>; readonly target: DrainTarget } }
  | { readonly tag: "WaitingApproval"; readonly value: { readonly notes: Option<string> } }
  | { readonly tag: "Paying"; readonly value: PaymentV2 }
  | { readonly tag: "Reconciling"; readonly value: PaymentV2 }
  | { readonly tag: "RetryWait"; readonly value: PaymentV2 }
  | { readonly tag: "Paid"; readonly value: string }
  | { readonly tag: "Rejected"; readonly value: string }
  | { readonly tag: "Cancelled" }
  | { readonly tag: "NeedsReconciliation"; readonly value: string };

export interface PayoutContext {
  readonly req: string;
  readonly amount: number;
}

export interface PayoutInitArgs {
  readonly req: string;
  readonly amount: number;
}

type PayoutEvent =
  | { readonly kind: "Approve"; readonly payload: { readonly who: string; readonly sig: string; readonly epoch: number } }
  | { readonly kind: "Cancel" }
  | { readonly kind: "CheckTimedOut" }
  | { readonly kind: "ApprovalExpired" }
  | { readonly kind: "RetryNow" }
  | { readonly kind: "Checks.run_budget::Pass" }
  | { readonly kind: "Checks.run_budget::Fail"; readonly payload: string }
  | { readonly kind: "Checks.run_budget::TimedOut" }
  | { readonly kind: "Checks.run_budget::UncertainCrash" }
  | { readonly kind: "Checks.cancel_budget::Drained" }
  | { readonly kind: "Checks.cancel_budget::TimedOut" }
  | { readonly kind: "Checks.cancel_budget::UncertainCrash" }
  | { readonly kind: "Checks.run_compliance::Pass" }
  | { readonly kind: "Checks.run_compliance::Fail"; readonly payload: string }
  | { readonly kind: "Checks.run_compliance::TimedOut" }
  | { readonly kind: "Checks.run_compliance::UncertainCrash" }
  | { readonly kind: "Checks.cancel_compliance::Drained" }
  | { readonly kind: "Checks.cancel_compliance::TimedOut" }
  | { readonly kind: "Checks.cancel_compliance::UncertainCrash" }
  | { readonly kind: "Bank.bank_payout::Paid"; readonly payload: string }
  | { readonly kind: "Bank.bank_payout::Fatal"; readonly payload: string }
  | { readonly kind: "Bank.bank_payout::TimedOut" }
  | { readonly kind: "Bank.bank_payout::Expired" }
  | { readonly kind: "Bank.bank_payout::UncertainCrash" }
  | { readonly kind: "Bank.bank_lookup::Found"; readonly payload: string }
  | { readonly kind: "Bank.bank_lookup::NotFound" }
  | { readonly kind: "Bank.bank_lookup::TimedOut" };

function assertNever(x: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(x)}`);
}

function upgradePayment(req: string, p: PaymentV1): PaymentV2 {
  return { token: p.token, key: `payout:${req}`, attempts: p.attempts, safeUntil: p.safeUntil };
}

export function migrateBaselineV1ToV2(old: PayoutStateV1, ctx: PayoutContext): PayoutStateV2 {
  switch (old.tag) {
    case "Checking":
      return { tag: "Checking", value: old.value };
    case "Draining":
      return { tag: "Draining", value: old.value };
    case "WaitingApproval":
      return { tag: "WaitingApproval", value: { notes: NONE } };
    case "Paying":
      return { tag: "Paying", value: upgradePayment(ctx.req, old.value) };
    case "Reconciling":
      return { tag: "Reconciling", value: upgradePayment(ctx.req, old.value) };
    case "RetryWait":
      return { tag: "RetryWait", value: upgradePayment(ctx.req, old.value) };
    case "Paid":
      return { tag: "Paid", value: old.value };
    case "Rejected":
      return { tag: "Rejected", value: old.value };
    case "Cancelled":
      return { tag: "Cancelled" };
    case "NeedsReconciliation":
      return { tag: "NeedsReconciliation", value: `payout:${ctx.req}` };
    default:
      return assertNever(old);
  }
}

const SIX_DAYS_MS = 6 * 86_400_000;

function stay(state: PayoutStateV2, emits: EmitCmd[] = [], outboxCmds: OutboxIntent[] = []): StepResult<PayoutStateV2> {
  return { nextState: state, entered: false, emits, outboxCmds, cancelledAttempts: [], timers: [] };
}

function enter(
  nextState: PayoutStateV2,
  emits: EmitCmd[] = [],
  outboxCmds: OutboxIntent[] = [],
  timers: TimerSpec[] = [],
): StepResult<PayoutStateV2> {
  return { nextState, entered: true, emits, outboxCmds, cancelledAttempts: [], timers };
}

export const tsBaselinePayoutFlow: MachineDefinition<PayoutStateV2, PayoutInitArgs, PayoutStateV1, PayoutContext> = {
  name: "PayoutFlow",
  version: 2,
  terminalTags: new Set(["Paid", "Rejected", "Cancelled", "NeedsReconciliation"]),

  extractContext(args): PayoutContext {
    return { req: args.req, amount: args.amount };
  },

  init(args, allocAttemptId): StepResult<PayoutStateV2> {
    if (!(args.amount > 0)) {
      throw new RefinementError("Amount", "self > 0", args.amount);
    }
    const bh: BudgetCheckHandle = { checkId: `${args.req}:budget` };
    const ch: ComplianceCheckHandle = { checkId: `${args.req}:compliance` };
    return enter(
      { tag: "Checking", value: { budget: { tag: "Some", value: bh }, compliance: { tag: "Some", value: ch } } },
      [{ kind: "Host.log", payload: { event: "payout_started", req: args.req } }],
      [
        { attemptId: allocAttemptId(), kind: "Checks.run_budget", payload: { req: args.req, amount: args.amount }, readonly: false, timeoutMs: 10_000 },
        { attemptId: allocAttemptId(), kind: "Checks.run_compliance", payload: { req: args.req, amount: args.amount }, readonly: false, timeoutMs: 10_000 },
      ],
      [{ name: "CheckTimedOut", delayMs: 30_000 }],
    );
  },

  migrate(fromVersion, oldState, ctx) {
    if (fromVersion === 1) return migrateBaselineV1ToV2(oldState, ctx);
    throw new Error(`Unsupported migration version: ${fromVersion}`);
  },

  step(state, rawEvent: InboundEvent, allocAttemptId, nowMs, ctx): StepResult<PayoutStateV2> {
    const ev = rawEvent as PayoutEvent;
    const { req, amount } = ctx;

    switch (state.tag) {
      case "Checking": {
        const s = state.value;
        switch (ev.kind) {
          case "Approve":
            return { nextState: state, entered: false, deferred: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [] };

          case "Checks.run_budget::Pass": {
            if (s.budget.tag === "None") return stay(state);
            const emits: EmitCmd[] = [{ kind: "Host.log", payload: { event: "budget_passed", req } }];
            if (s.compliance.tag === "Some") {
              return stay({ tag: "Checking", value: { budget: NONE, compliance: s.compliance } }, emits);
            }
            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
          }

          case "Checks.run_compliance::Pass": {
            if (s.compliance.tag === "None") return stay(state);
            const emits: EmitCmd[] = [{ kind: "Host.log", payload: { event: "compliance_passed", req } }];
            if (s.budget.tag === "Some") {
              return stay({ tag: "Checking", value: { budget: s.budget, compliance: NONE } }, emits);
            }
            return enter({ tag: "WaitingApproval", value: { notes: NONE } }, emits, [], [{ name: "ApprovalExpired", delayMs: 24 * 3_600_000 }]);
          }

          case "Checks.run_budget::Fail": {
            if (s.budget.tag === "None") return stay(state);
            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "budget_failed", reason: ev.payload } }];
            if (s.compliance.tag === "Some") {
              return enter(
                { tag: "Draining", value: { budget: NONE, compliance: s.compliance, target: { tag: "ToRejected", value: ev.payload } } },
                emits,
                [{ attemptId: allocAttemptId(), kind: "Checks.cancel_compliance", payload: { req, checkId: s.compliance.value.checkId }, readonly: false, timeoutMs: 5_000 }],
              );
            }
            return enter({ tag: "Rejected", value: ev.payload }, emits);
          }

          case "Checks.run_compliance::Fail": {
            if (s.compliance.tag === "None") return stay(state);
            const emits: EmitCmd[] = [{ kind: "Host.log_reason", payload: { event: "compliance_failed", reason: ev.payload } }];
            if (s.budget.tag === "Some") {
              return enter(
                { tag: "Draining", value: { budget: s.budget, compliance: NONE, target: { tag: "ToRejected", value: ev.payload } } },
                emits,
                [{ attemptId: allocAttemptId(), kind: "Checks.cancel_budget", payload: { req, checkId: s.budget.value.checkId }, readonly: false, timeoutMs: 5_000 }],
              );
            }
            return enter({ tag: "Rejected", value: ev.payload }, emits);
          }

          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "CheckTimedOut": {
            const cmds: OutboxIntent[] = [];
            if (s.budget.tag === "Some") {
              cmds.push({ attemptId: allocAttemptId(), kind: "Checks.cancel_budget", payload: { req, checkId: s.budget.value.checkId }, readonly: false, timeoutMs: 5_000 });
            }
            if (s.compliance.tag === "Some") {
              cmds.push({ attemptId: allocAttemptId(), kind: "Checks.cancel_compliance", payload: { req, checkId: s.compliance.value.checkId }, readonly: false, timeoutMs: 5_000 });
            }
            if (cmds.length === 0) return enter({ tag: "Rejected", value: "checks_timed_out" });
            return enter(
              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target: { tag: "ToRejected", value: "checks_timed_out" } } },
              [{ kind: "Host.log", payload: { event: "checks_timed_out_draining", req } }],
              cmds,
            );
          }

          case "Cancel": {
            const cmds: OutboxIntent[] = [];
            if (s.budget.tag === "Some") {
              cmds.push({ attemptId: allocAttemptId(), kind: "Checks.cancel_budget", payload: { req, checkId: s.budget.value.checkId }, readonly: false, timeoutMs: 5_000 });
            }
            if (s.compliance.tag === "Some") {
              cmds.push({ attemptId: allocAttemptId(), kind: "Checks.cancel_compliance", payload: { req, checkId: s.compliance.value.checkId }, readonly: false, timeoutMs: 5_000 });
            }
            if (cmds.length === 0) return enter({ tag: "Cancelled" });
            return enter(
              { tag: "Draining", value: { budget: s.budget, compliance: s.compliance, target: { tag: "ToCancelled" } } },
              [{ kind: "Host.log", payload: { event: "payout_cancelling", req } }],
              cmds,
            );
          }

          case "ApprovalExpired":
          case "RetryNow":
          case "Checks.cancel_budget::Drained":
          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash":
          case "Checks.cancel_compliance::Drained":
          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash":
          case "Bank.bank_payout::Paid":
          case "Bank.bank_payout::Fatal":
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::Expired":
          case "Bank.bank_payout::UncertainCrash":
          case "Bank.bank_lookup::Found":
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            return stay(state);

          default:
            return assertNever(ev);
        }
      }

      case "Draining": {
        const d = state.value;
        switch (ev.kind) {
          case "Checks.cancel_budget::Drained": {
            if (d.budget.tag === "None") return stay(state);
            if (d.compliance.tag === "Some") {
              return stay({ tag: "Draining", value: { budget: NONE, compliance: d.compliance, target: d.target } });
            }
            return d.target.tag === "ToCancelled"
              ? enter({ tag: "Cancelled" }, [{ kind: "Host.log", payload: { event: "payout_cancelled", req } }])
              : enter({ tag: "Rejected", value: d.target.value }, [{ kind: "Host.log_reason", payload: { event: "payout_rejected", reason: d.target.value } }]);
          }

          case "Checks.cancel_compliance::Drained": {
            if (d.compliance.tag === "None") return stay(state);
            if (d.budget.tag === "Some") {
              return stay({ tag: "Draining", value: { budget: d.budget, compliance: NONE, target: d.target } });
            }
            return d.target.tag === "ToCancelled"
              ? enter({ tag: "Cancelled" }, [{ kind: "Host.log", payload: { event: "payout_cancelled", req } }])
              : enter({ tag: "Rejected", value: d.target.value }, [{ kind: "Host.log_reason", payload: { event: "payout_rejected", reason: d.target.value } }]);
          }

          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash": {
            if (d.budget.tag === "None") return stay(state);
            return stay(
              state,
              [{ kind: "Host.log", payload: { event: "drain_budget_retry", req } }],
              [{ attemptId: allocAttemptId(), kind: "Checks.cancel_budget", payload: { req, checkId: d.budget.value.checkId }, readonly: false, timeoutMs: 5_000 }],
            );
          }

          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash": {
            if (d.compliance.tag === "None") return stay(state);
            return stay(
              state,
              [{ kind: "Host.log", payload: { event: "drain_compliance_retry", req } }],
              [{ attemptId: allocAttemptId(), kind: "Checks.cancel_compliance", payload: { req, checkId: d.compliance.value.checkId }, readonly: false, timeoutMs: 5_000 }],
            );
          }

          case "Cancel":
          case "Approve":
          case "CheckTimedOut":
          case "ApprovalExpired":
          case "RetryNow":
          case "Checks.run_budget::Pass":
          case "Checks.run_budget::Fail":
          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.run_compliance::Pass":
          case "Checks.run_compliance::Fail":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "Bank.bank_payout::Paid":
          case "Bank.bank_payout::Fatal":
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::Expired":
          case "Bank.bank_payout::UncertainCrash":
          case "Bank.bank_lookup::Found":
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            return stay(state);

          default:
            return assertNever(ev);
        }
      }

      case "WaitingApproval": {
        switch (ev.kind) {
          case "Approve": {
            const v = verifyApprovalBaseline(req, ev.payload.who, ev.payload.sig, ev.payload.epoch);
            if (v.tag === "Err") {
              return stay(state, [{ kind: "Host.log_reason", payload: { event: "approval_invalid", reason: v.value } }]);
            }
            const key = `payout:${req}`;
            const safeUntil = nowMs + SIX_DAYS_MS;
            return enter(
              { tag: "Paying", value: { token: v.value, key, attempts: 1, safeUntil } },
              [{ kind: "Host.log", payload: { event: "approval_accepted", req } }],
              [{ attemptId: allocAttemptId(), kind: "Bank.bank_payout", payload: { token: v.value, amount, key }, readonly: false, timeoutMs: 10_000, safeUntilMs: safeUntil }],
            );
          }
          case "Cancel":
            return enter({ tag: "Cancelled" }, [{ kind: "Host.log", payload: { event: "payout_cancelled", req } }]);
          case "ApprovalExpired":
            return enter({ tag: "Rejected", value: "approval_expired" }, [{ kind: "Host.log", payload: { event: "approval_expired", req } }]);
          case "CheckTimedOut":
          case "RetryNow":
          case "Checks.run_budget::Pass":
          case "Checks.run_budget::Fail":
          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.cancel_budget::Drained":
          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash":
          case "Checks.run_compliance::Pass":
          case "Checks.run_compliance::Fail":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "Checks.cancel_compliance::Drained":
          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash":
          case "Bank.bank_payout::Paid":
          case "Bank.bank_payout::Fatal":
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::Expired":
          case "Bank.bank_payout::UncertainCrash":
          case "Bank.bank_lookup::Found":
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            return stay(state);
          default:
            return assertNever(ev);
        }
      }

      case "Paying": {
        const p = state.value;
        switch (ev.kind) {
          case "Bank.bank_payout::Paid":
            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_paid", req } }]);
          case "Bank.bank_payout::Fatal":
            if (p.attempts >= 2) {
              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log_reason", payload: { event: "payout_retry_failed", reason: ev.payload } }]);
            }
            return enter({ tag: "Rejected", value: ev.payload }, [{ kind: "Host.log_reason", payload: { event: "payout_fatal", reason: ev.payload } }]);
          case "Bank.bank_payout::Expired":
            return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_expired_reconcile", req } }]);
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::UncertainCrash":
            return enter(
              { tag: "Reconciling", value: p },
              [{ kind: "Host.log", payload: { event: "payout_reconciling", req } }],
              [{ attemptId: allocAttemptId(), kind: "Bank.bank_lookup", payload: { key: p.key }, readonly: true, timeoutMs: 5_000 }],
            );
          case "Cancel":
          case "Approve":
          case "CheckTimedOut":
          case "ApprovalExpired":
          case "RetryNow":
          case "Checks.run_budget::Pass":
          case "Checks.run_budget::Fail":
          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.cancel_budget::Drained":
          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash":
          case "Checks.run_compliance::Pass":
          case "Checks.run_compliance::Fail":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "Checks.cancel_compliance::Drained":
          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash":
          case "Bank.bank_lookup::Found":
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            return stay(state);
          default:
            return assertNever(ev);
        }
      }

      case "Reconciling": {
        const p = state.value;
        switch (ev.kind) {
          case "Bank.bank_lookup::Found":
            return enter({ tag: "Paid", value: ev.payload }, [{ kind: "Host.log", payload: { event: "payout_reconciled_paid", req } }]);
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            if (nowMs >= p.safeUntil) {
              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_past_safe_until", req } }]);
            }
            if (p.attempts >= 5) {
              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_max_attempts", req } }]);
            }
            return enter(
              { tag: "RetryWait", value: p },
              [{ kind: "Host.log", payload: { event: "payout_retry_scheduled", req } }],
              [],
              [{ name: "RetryNow", delayMs: 5_000 }],
            );
          case "Cancel":
          case "Approve":
          case "CheckTimedOut":
          case "ApprovalExpired":
          case "RetryNow":
          case "Checks.run_budget::Pass":
          case "Checks.run_budget::Fail":
          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.cancel_budget::Drained":
          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash":
          case "Checks.run_compliance::Pass":
          case "Checks.run_compliance::Fail":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "Checks.cancel_compliance::Drained":
          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash":
          case "Bank.bank_payout::Paid":
          case "Bank.bank_payout::Fatal":
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::Expired":
          case "Bank.bank_payout::UncertainCrash":
            return stay(state);
          default:
            return assertNever(ev);
        }
      }

      case "RetryWait": {
        const p = state.value;
        switch (ev.kind) {
          case "RetryNow":
            if (nowMs >= p.safeUntil) {
              return enter({ tag: "NeedsReconciliation", value: p.key }, [{ kind: "Host.log", payload: { event: "payout_past_safe_until", req } }]);
            }
            return enter(
              { tag: "Paying", value: { ...p, attempts: p.attempts + 1 } },
              [{ kind: "Host.log", payload: { event: "payout_retrying", req } }],
              [{ attemptId: allocAttemptId(), kind: "Bank.bank_payout", payload: { token: p.token, amount, key: p.key }, readonly: false, timeoutMs: 10_000, safeUntilMs: p.safeUntil }],
            );
          case "Cancel":
          case "Approve":
          case "CheckTimedOut":
          case "ApprovalExpired":
          case "Checks.run_budget::Pass":
          case "Checks.run_budget::Fail":
          case "Checks.run_budget::TimedOut":
          case "Checks.run_budget::UncertainCrash":
          case "Checks.cancel_budget::Drained":
          case "Checks.cancel_budget::TimedOut":
          case "Checks.cancel_budget::UncertainCrash":
          case "Checks.run_compliance::Pass":
          case "Checks.run_compliance::Fail":
          case "Checks.run_compliance::TimedOut":
          case "Checks.run_compliance::UncertainCrash":
          case "Checks.cancel_compliance::Drained":
          case "Checks.cancel_compliance::TimedOut":
          case "Checks.cancel_compliance::UncertainCrash":
          case "Bank.bank_payout::Paid":
          case "Bank.bank_payout::Fatal":
          case "Bank.bank_payout::TimedOut":
          case "Bank.bank_payout::Expired":
          case "Bank.bank_payout::UncertainCrash":
          case "Bank.bank_lookup::Found":
          case "Bank.bank_lookup::NotFound":
          case "Bank.bank_lookup::TimedOut":
            return stay(state);
          default:
            return assertNever(ev);
        }
      }

      case "Paid":
      case "Rejected":
      case "Cancelled":
      case "NeedsReconciliation":
        return stay(state);

      default:
        return assertNever(state);
    }
  },
};
