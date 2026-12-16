// Strong, idiomatic exhaustive TypeScript baseline for Pi's TaskScheduler ownership slice.
// Uses strict discriminated unions, assertNever exhaustiveness, immutable context, and exhaustive v1 -> v2 migration.
// Note what TypeScript CANNOT enforce statically: `child` obligations are ordinary JS objects
// that any branch can silently drop without a compile error.

import {
  NONE,
  type EmitCmd,
  type InboundEvent,
  type MachineDefinition,
  type Option,
  type OutboxIntent,
  type StepResult,
} from "@gamma/runtime";

export interface ChildHandle {
  readonly childId: string;
}

export type DrainTarget = { readonly tag: "ToCancelled" } | { readonly tag: "ToTimedOut" };

export interface SchedulerContext {
  readonly taskId: string;
}

export type SchedulerStateV1 =
  | { readonly tag: "Running"; readonly value: { readonly child: ChildHandle; readonly retries: number; readonly safeUntilMs: number } }
  | { readonly tag: "Draining"; readonly value: { readonly child: ChildHandle; readonly target: DrainTarget } }
  | { readonly tag: "WaitingApproval"; readonly value: { readonly result: string; readonly notes: Option<string> } }
  | { readonly tag: "Completed"; readonly value: { readonly result: string; readonly approver: string } }
  | { readonly tag: "Cancelled" }
  | { readonly tag: "TimedOut"; readonly value: string };

export type SchedulerStateV2 =
  | { readonly tag: "Running"; readonly value: { readonly child: ChildHandle; readonly retries: number; readonly safeUntilMs: number; readonly notes: Option<string> } }
  | { readonly tag: "Draining"; readonly value: { readonly child: ChildHandle; readonly target: DrainTarget } }
  | { readonly tag: "WaitingApproval"; readonly value: { readonly result: string; readonly notes: Option<string> } }
  | { readonly tag: "Completed"; readonly value: { readonly result: string; readonly approver: string } }
  | { readonly tag: "Cancelled" }
  | { readonly tag: "TimedOut"; readonly value: string };

export interface SchedulerInitArgs {
  readonly taskId: string;
  readonly childId: string;
  readonly safeWindowMs: Option<number>;
}

export type SchedulerEvent =
  | { readonly kind: "Cancel" }
  | { readonly kind: "Approve"; readonly payload: string }
  | { readonly kind: "RetryChild" }
  | { readonly kind: "Ping" }
  | { readonly kind: "RunTimeout"; readonly payload: { readonly at: number } }
  | { readonly kind: "ApprovalExpired"; readonly payload: { readonly at: number } }
  | { readonly kind: "ChildRuntime.run_child::Done"; readonly payload: string }
  | { readonly kind: "ChildRuntime.run_child::Failed"; readonly payload: string }
  | { readonly kind: "ChildRuntime.run_child::TimedOut" }
  | { readonly kind: "ChildRuntime.run_child::Expired" }
  | { readonly kind: "ChildRuntime.run_child::UncertainCrash" }
  | { readonly kind: "ChildRuntime.probe_child::Found"; readonly payload: string }
  | { readonly kind: "ChildRuntime.probe_child::NotFound" }
  | { readonly kind: "ChildRuntime.probe_child::TimedOut" }
  | { readonly kind: "ChildRuntime.cancel_child::Drained" }
  | { readonly kind: "ChildRuntime.cancel_child::TimedOut" }
  | { readonly kind: "ChildRuntime.cancel_child::UncertainCrash" };

function assertNever(x: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(x)}`);
}

const RUN_TIMEOUT_MS = 30_000;
const APPROVAL_TIMEOUT_MS = 60_000;

export function migrateV1ToV2(old: SchedulerStateV1, _ctx: SchedulerContext): SchedulerStateV2 {
  switch (old.tag) {
    case "Running":
      return { tag: "Running", value: { ...old.value, notes: NONE } };
    case "Draining":
      return { tag: "Draining", value: old.value };
    case "WaitingApproval":
      return { tag: "WaitingApproval", value: old.value };
    case "Completed":
      return { tag: "Completed", value: old.value };
    case "Cancelled":
      return { tag: "Cancelled" };
    case "TimedOut":
      return { tag: "TimedOut", value: old.value };
    default:
      return assertNever(old);
  }
}

export const tsBaselineScheduler: MachineDefinition<
  SchedulerStateV2,
  SchedulerInitArgs,
  SchedulerStateV1,
  SchedulerContext
> = {
  name: "TaskScheduler",
  version: 2,
  terminalTags: new Set(["Completed", "Cancelled", "TimedOut"]),

  extractContext(args): SchedulerContext {
    return { taskId: args.taskId };
  },

  init(args, allocAttemptId, nowMs, ctx): StepResult<SchedulerStateV2> {
    const child: ChildHandle = { childId: args.childId };
    const windowMs = args.safeWindowMs.tag === "Some" ? args.safeWindowMs.value : 3_600_000;
    const safeUntilMs = nowMs + windowMs;
    if (!Number.isSafeInteger(safeUntilMs)) {
      return {
        nextState: { tag: "TimedOut", value: "window_out_of_range" },
        entered: true, emits: [], outboxCmds: [], cancelledAttempts: [], timers: [],
      };
    }
    const outboxCmds: OutboxIntent[] = [
      {
        attemptId: allocAttemptId(),
        kind: "ChildRuntime.run_child",
        payload: { taskId: ctx.taskId, childId: child.childId },
        readonly: false,
        timeoutMs: 10_000,
        safeUntilMs,
      },
    ];
    return {
      nextState: {
        tag: "Running",
        value: { child, retries: 0, safeUntilMs, notes: NONE },
      },
      entered: true,
      emits: [{ kind: "Host.log", payload: { event: "task_started", taskId: ctx.taskId } }],
      outboxCmds,
      cancelledAttempts: [],
      timers: [{ name: "RunTimeout", delayMs: RUN_TIMEOUT_MS }],
    };
  },

  migrate(fromVersion, oldState, ctx) {
    if (fromVersion === 1) return migrateV1ToV2(oldState, ctx);
    throw new Error(`Unsupported migration version: ${fromVersion}`);
  },

  step(state, rawEvent, allocAttemptId, nowMs, ctx): StepResult<SchedulerStateV2> {
    const taskId = ctx.taskId;
    const event = rawEvent as SchedulerEvent;
    const stay = (nextState: SchedulerStateV2, emits: readonly EmitCmd[] = []): StepResult<SchedulerStateV2> => ({
      nextState,
      entered: false,
      emits,
      outboxCmds: [],
      cancelledAttempts: [],
      timers: [],
    });

    switch (state.tag) {
      case "Running": {
        const r = state.value;
        switch (event.kind) {
          case "Approve":
            return {
              nextState: state,
              entered: false,
              deferred: true,
              emits: [],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "Ping":
            return stay(state, [{ kind: "Host.log", payload: { event: "ping", taskId } }]);

          case "RetryChild":
            if (nowMs >= r.safeUntilMs) {
              return {
                nextState: { tag: "Draining", value: { child: r.child, target: { tag: "ToTimedOut" } } },
                entered: true,
                emits: [{ kind: "Host.log", payload: { event: "retry_past_safe_until", taskId } }],
                outboxCmds: [{
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                }],
                cancelledAttempts: [],
                timers: [],
              };
            }
            // Entry before the cutoff replaces the command and the 30 s timer.
            return {
              nextState: { tag: "Running", value: { ...r, retries: r.retries + 1 } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_retried", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.run_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 10_000,
                  safeUntilMs: r.safeUntilMs,
                },
              ],
              cancelledAttempts: [],
              timers: [{ name: "RunTimeout", delayMs: RUN_TIMEOUT_MS }],
            };

          case "Cancel":
            return {
              nextState: { tag: "Draining", value: { child: r.child, target: { tag: "ToCancelled" } } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_draining", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "RunTimeout":
            return {
              nextState: { tag: "Draining", value: { child: r.child, target: { tag: "ToTimedOut" } } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_timeout_draining", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "ChildRuntime.run_child::Done":
            return {
              nextState: { tag: "WaitingApproval", value: { result: event.payload, notes: r.notes } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_done", taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [{ name: "ApprovalExpired", delayMs: APPROVAL_TIMEOUT_MS }],
            };

          case "ChildRuntime.run_child::Failed":
            return {
              nextState: { tag: "Cancelled" },
              entered: true,
              emits: [{ kind: "Host.log_reason", payload: { event: "child_failed", reason: event.payload } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "ChildRuntime.run_child::Expired":
            return {
              nextState: { tag: "Draining", value: { child: r.child, target: { tag: "ToTimedOut" } } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_expired", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "ChildRuntime.run_child::TimedOut":
          case "ChildRuntime.run_child::UncertainCrash":
            return {
              nextState: state,
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "child_probing", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.probe_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: true,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "ChildRuntime.probe_child::Found":
            return {
              nextState: { tag: "WaitingApproval", value: { result: event.payload, notes: r.notes } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_reconciled", taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [{ name: "ApprovalExpired", delayMs: APPROVAL_TIMEOUT_MS }],
            };

          case "ChildRuntime.probe_child::NotFound":
          case "ChildRuntime.probe_child::TimedOut":
            if (nowMs >= r.safeUntilMs) {
              return {
                nextState: { tag: "Draining", value: { child: r.child, target: { tag: "ToTimedOut" } } },
                entered: true,
                emits: [{ kind: "Host.log", payload: { event: "probe_past_safe_until", taskId } }],
                outboxCmds: [
                  {
                    attemptId: allocAttemptId(),
                    kind: "ChildRuntime.cancel_child",
                    payload: { taskId, childId: r.child.childId },
                    readonly: false,
                    timeoutMs: 5_000,
                  },
                ],
                cancelledAttempts: [],
                timers: [],
              };
            }
            return {
              nextState: { tag: "Running", value: { ...r, retries: r.retries + 1 } },
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "child_retry_after_probe", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.run_child",
                  payload: { taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 10_000,
                  safeUntilMs: r.safeUntilMs,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "ApprovalExpired":
          case "ChildRuntime.cancel_child::Drained":
          case "ChildRuntime.cancel_child::TimedOut":
          case "ChildRuntime.cancel_child::UncertainCrash":
            return stay(state);

          default:
            return assertNever(event);
        }
      }

      case "Draining": {
        const d = state.value;
        switch (event.kind) {
          case "ChildRuntime.cancel_child::Drained":
            return d.target.tag === "ToCancelled"
              ? {
                  nextState: { tag: "Cancelled" },
                  entered: true,
                  emits: [{ kind: "Host.log", payload: { event: "task_cancelled", taskId } }],
                  outboxCmds: [],
                  cancelledAttempts: [],
                  timers: [],
                }
              : {
                  nextState: { tag: "TimedOut", value: "run_timeout" },
                  entered: true,
                  emits: [{ kind: "Host.log", payload: { event: "task_timed_out", taskId } }],
                  outboxCmds: [],
                  cancelledAttempts: [],
                  timers: [],
                };

          case "ChildRuntime.cancel_child::TimedOut":
          case "ChildRuntime.cancel_child::UncertainCrash":
            return {
              nextState: state,
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "drain_retry", taskId } }],
              outboxCmds: [
                {
                  attemptId: allocAttemptId(),
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId, childId: d.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };

          case "Cancel":
          case "Approve":
          case "RetryChild":
          case "Ping":
          case "RunTimeout":
          case "ApprovalExpired":
          case "ChildRuntime.run_child::Done":
          case "ChildRuntime.run_child::Failed":
          case "ChildRuntime.run_child::TimedOut":
          case "ChildRuntime.run_child::Expired":
          case "ChildRuntime.run_child::UncertainCrash":
          case "ChildRuntime.probe_child::Found":
          case "ChildRuntime.probe_child::NotFound":
          case "ChildRuntime.probe_child::TimedOut":
            return stay(state);

          default:
            return assertNever(event);
        }
      }

      case "WaitingApproval": {
        const w = state.value;
        switch (event.kind) {
          case "Approve":
            return {
              nextState: { tag: "Completed", value: { result: w.result, approver: event.payload } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_completed", taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "Cancel":
            return {
              nextState: { tag: "Cancelled" },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_cancelled", taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "ApprovalExpired":
            return {
              nextState: { tag: "TimedOut", value: "approval_expired" },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "approval_expired", taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "RetryChild":
          case "Ping":
          case "RunTimeout":
          case "ChildRuntime.run_child::Done":
          case "ChildRuntime.run_child::Failed":
          case "ChildRuntime.run_child::TimedOut":
          case "ChildRuntime.run_child::Expired":
          case "ChildRuntime.run_child::UncertainCrash":
          case "ChildRuntime.probe_child::Found":
          case "ChildRuntime.probe_child::NotFound":
          case "ChildRuntime.probe_child::TimedOut":
          case "ChildRuntime.cancel_child::Drained":
          case "ChildRuntime.cancel_child::TimedOut":
          case "ChildRuntime.cancel_child::UncertainCrash":
            return stay(state);

          default:
            return assertNever(event);
        }
      }

      case "Completed":
      case "Cancelled":
      case "TimedOut":
        return stay(state);

      default:
        return assertNever(state);
    }
  },
};
