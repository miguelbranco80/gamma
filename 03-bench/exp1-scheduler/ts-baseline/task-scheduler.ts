// Strong, idiomatic exhaustive TypeScript baseline for Pi's TaskScheduler ownership slice.
// Uses strict discriminated unions, assertNever exhaustiveness, and exhaustive v1 -> v2 migration.
// Note what TypeScript CANNOT enforce statically: `child` obligations are ordinary JS objects
// that any branch can silently drop without a compile error.

import {
  NONE,
  type AttemptId,
  type EmitCmd,
  type InboundEvent,
  type MachineDefinition,
  type Option,
  type OutboxIntent,
  type StepResult,
} from "../runner/types.ts";

export interface ChildHandle {
  readonly childId: string;
}

export type DrainTarget = { readonly tag: "ToCancelled" } | { readonly tag: "ToTimedOut" };

export interface RunDataV1 {
  readonly taskId: string;
  readonly child: ChildHandle;
  readonly childAttempt: AttemptId;
  readonly retries: number;
  readonly safeUntilMs: number;
}

export interface RunDataV2 extends RunDataV1 {
  readonly notes: Option<string>;
}

export interface DrainData {
  readonly taskId: string;
  readonly child: ChildHandle;
  readonly drainAttempt: AttemptId;
  readonly target: DrainTarget;
}

export interface ApprovalData {
  readonly taskId: string;
  readonly result: string;
  readonly notes: Option<string>;
}

export interface DoneData {
  readonly taskId: string;
  readonly result: string;
  readonly approver: string;
}

export interface CancelData {
  readonly taskId: string;
}

export interface TimeoutData {
  readonly taskId: string;
  readonly reason: string;
}

export type SchedulerStateV1 =
  | { readonly tag: "Running"; readonly value: RunDataV1 }
  | { readonly tag: "Draining"; readonly value: DrainData }
  | { readonly tag: "WaitingApproval"; readonly value: ApprovalData }
  | { readonly tag: "Completed"; readonly value: DoneData }
  | { readonly tag: "Cancelled"; readonly value: CancelData }
  | { readonly tag: "TimedOut"; readonly value: TimeoutData };

export type SchedulerStateV2 =
  | { readonly tag: "Running"; readonly value: RunDataV2 }
  | { readonly tag: "Draining"; readonly value: DrainData }
  | { readonly tag: "WaitingApproval"; readonly value: ApprovalData }
  | { readonly tag: "Completed"; readonly value: DoneData }
  | { readonly tag: "Cancelled"; readonly value: CancelData }
  | { readonly tag: "TimedOut"; readonly value: TimeoutData };

export interface SchedulerInitArgs {
  readonly taskId: string;
  readonly childId: string;
  readonly safeWindowMs: Option<number>;
}

export type SchedulerEvent =
  | { readonly kind: "Cancel" }
  | { readonly kind: "Approve"; readonly payload: { readonly approver: string } }
  | { readonly kind: "RetryChild" }
  | { readonly kind: "Ping" }
  | { readonly kind: "RunTimeout"; readonly payload: { readonly at: number } }
  | { readonly kind: "ApprovalExpired"; readonly payload: { readonly at: number } }
  | { readonly kind: "ChildRuntime.run_child::Done"; readonly payload: { readonly output: string } }
  | { readonly kind: "ChildRuntime.run_child::Failed"; readonly payload: { readonly reason: string } }
  | { readonly kind: "ChildRuntime.run_child::TimedOut" }
  | { readonly kind: "ChildRuntime.run_child::Expired" }
  | { readonly kind: "ChildRuntime.run_child::UncertainCrash" }
  | { readonly kind: "ChildRuntime.probe_child::Found"; readonly payload: { readonly output: string } }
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

export function migrateV1ToV2(old: SchedulerStateV1): SchedulerStateV2 {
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
      return { tag: "Cancelled", value: old.value };
    case "TimedOut":
      return { tag: "TimedOut", value: old.value };
    default:
      return assertNever(old);
  }
}

export const tsBaselineScheduler: MachineDefinition<
  SchedulerStateV2,
  SchedulerInitArgs,
  SchedulerStateV1
> = {
  name: "TaskScheduler",
  version: 2,
  terminalTags: new Set(["Completed", "Cancelled", "TimedOut"]),

  init(args, allocAttemptId, nowMs): StepResult<SchedulerStateV2> {
    const child: ChildHandle = { childId: args.childId };
    const childAttempt = allocAttemptId();
    const windowMs = args.safeWindowMs.tag === "Some" ? args.safeWindowMs.value : 3_600_000;
    const safeUntilMs = nowMs + windowMs;
    const outboxCmds: OutboxIntent[] = [
      {
        attemptId: childAttempt,
        kind: "ChildRuntime.run_child",
        payload: { taskId: args.taskId, childId: child.childId },
        readonly: false,
        timeoutMs: 10_000,
        safeUntilMs,
      },
    ];
    return {
      nextState: {
        tag: "Running",
        value: {
          taskId: args.taskId,
          child,
          childAttempt,
          retries: 0,
          safeUntilMs,
          notes: NONE,
        },
      },
      entered: true,
      emits: [{ kind: "Host.log", payload: { event: "task_started", taskId: args.taskId } }],
      outboxCmds,
      cancelledAttempts: [],
      timers: [{ name: "RunTimeout", delayMs: RUN_TIMEOUT_MS }],
    };
  },

  migrate(fromVersion, oldState) {
    if (fromVersion === 1) return migrateV1ToV2(oldState);
    throw new Error(`Unsupported migration version: ${fromVersion}`);
  },

  step(state, rawEvent, allocAttemptId, nowMs): StepResult<SchedulerStateV2> {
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
            // Defer early approval until WaitingApproval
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
            // Stay in Running without resetting timers or replaying deferred events
            return stay(state, [{ kind: "Host.log", payload: { event: "ping", taskId: r.taskId } }]);

          case "RetryChild": {
            // Same-state `enter Running`: resets timer AND triggers deferred replay check
            const nextAttempt = allocAttemptId();
            return {
              nextState: {
                tag: "Running",
                value: { ...r, childAttempt: nextAttempt, retries: r.retries + 1 },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_retried", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: nextAttempt,
                  kind: "ChildRuntime.run_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 10_000,
                  safeUntilMs: r.safeUntilMs,
                },
              ],
              cancelledAttempts: [r.childAttempt],
              timers: [{ name: "RunTimeout", delayMs: RUN_TIMEOUT_MS }],
            };
          }

          case "Cancel": {
            const drainAttempt = allocAttemptId();
            return {
              nextState: {
                tag: "Draining",
                value: {
                  taskId: r.taskId,
                  child: r.child,
                  drainAttempt,
                  target: { tag: "ToCancelled" },
                },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_draining", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: drainAttempt,
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [r.childAttempt],
              timers: [],
            };
          }

          case "RunTimeout": {
            const drainAttempt = allocAttemptId();
            return {
              nextState: {
                tag: "Draining",
                value: {
                  taskId: r.taskId,
                  child: r.child,
                  drainAttempt,
                  target: { tag: "ToTimedOut" },
                },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_timeout_draining", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: drainAttempt,
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [r.childAttempt],
              timers: [],
            };
          }

          case "ChildRuntime.run_child::Done":
            return {
              nextState: {
                tag: "WaitingApproval",
                value: { taskId: r.taskId, result: event.payload.output, notes: r.notes },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_done", taskId: r.taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [{ name: "ApprovalExpired", delayMs: APPROVAL_TIMEOUT_MS }],
            };

          case "ChildRuntime.run_child::Failed":
            return {
              nextState: { tag: "Cancelled", value: { taskId: r.taskId } },
              entered: true,
              emits: [{ kind: "Host.log_reason", payload: { event: "child_failed", reason: event.payload.reason } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "ChildRuntime.run_child::Expired": {
            const drainAttempt = allocAttemptId();
            return {
              nextState: {
                tag: "Draining",
                value: {
                  taskId: r.taskId,
                  child: r.child,
                  drainAttempt,
                  target: { tag: "ToTimedOut" },
                },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_expired", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: drainAttempt,
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };
          }

          case "ChildRuntime.run_child::TimedOut":
          case "ChildRuntime.run_child::UncertainCrash": {
            // Reconcile via readonly probe_child before deciding
            const probeAttempt = allocAttemptId();
            return {
              nextState: { tag: "Running", value: { ...r, childAttempt: probeAttempt } },
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "child_probing", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: probeAttempt,
                  kind: "ChildRuntime.probe_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: true,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };
          }

          case "ChildRuntime.probe_child::Found":
            return {
              nextState: {
                tag: "WaitingApproval",
                value: { taskId: r.taskId, result: event.payload.output, notes: r.notes },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "child_reconciled", taskId: r.taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [{ name: "ApprovalExpired", delayMs: APPROVAL_TIMEOUT_MS }],
            };

          case "ChildRuntime.probe_child::NotFound":
          case "ChildRuntime.probe_child::TimedOut": {
            if (nowMs >= r.safeUntilMs) {
              const drainAttempt = allocAttemptId();
              return {
                nextState: {
                  tag: "Draining",
                  value: {
                    taskId: r.taskId,
                    child: r.child,
                    drainAttempt,
                    target: { tag: "ToTimedOut" },
                  },
                },
                entered: true,
                emits: [{ kind: "Host.log", payload: { event: "probe_past_safe_until", taskId: r.taskId } }],
                outboxCmds: [
                  {
                    attemptId: drainAttempt,
                    kind: "ChildRuntime.cancel_child",
                    payload: { taskId: r.taskId, childId: r.child.childId },
                    readonly: false,
                    timeoutMs: 5_000,
                  },
                ],
                cancelledAttempts: [],
                timers: [],
              };
            }
            const retryAttempt = allocAttemptId();
            return {
              nextState: {
                tag: "Running",
                value: { ...r, childAttempt: retryAttempt, retries: r.retries + 1 },
              },
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "child_retry_after_probe", taskId: r.taskId } }],
              outboxCmds: [
                {
                  attemptId: retryAttempt,
                  kind: "ChildRuntime.run_child",
                  payload: { taskId: r.taskId, childId: r.child.childId },
                  readonly: false,
                  timeoutMs: 10_000,
                  safeUntilMs: r.safeUntilMs,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };
          }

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
                  nextState: { tag: "Cancelled", value: { taskId: d.taskId } },
                  entered: true,
                  emits: [{ kind: "Host.log", payload: { event: "task_cancelled", taskId: d.taskId } }],
                  outboxCmds: [],
                  cancelledAttempts: [],
                  timers: [],
                }
              : {
                  nextState: { tag: "TimedOut", value: { taskId: d.taskId, reason: "run_timeout" } },
                  entered: true,
                  emits: [{ kind: "Host.log", payload: { event: "task_timed_out", taskId: d.taskId } }],
                  outboxCmds: [],
                  cancelledAttempts: [],
                  timers: [],
                };

          case "ChildRuntime.cancel_child::TimedOut":
          case "ChildRuntime.cancel_child::UncertainCrash": {
            // Re-issue cancel_child until child settles cleanly
            const retryDrain = allocAttemptId();
            return {
              nextState: { tag: "Draining", value: { ...d, drainAttempt: retryDrain } },
              entered: false,
              emits: [{ kind: "Host.log", payload: { event: "drain_retry", taskId: d.taskId } }],
              outboxCmds: [
                {
                  attemptId: retryDrain,
                  kind: "ChildRuntime.cancel_child",
                  payload: { taskId: d.taskId, childId: d.child.childId },
                  readonly: false,
                  timeoutMs: 5_000,
                },
              ],
              cancelledAttempts: [],
              timers: [],
            };
          }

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
              nextState: {
                tag: "Completed",
                value: { taskId: w.taskId, result: w.result, approver: event.payload.approver },
              },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_completed", taskId: w.taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "Cancel":
            return {
              nextState: { tag: "Cancelled", value: { taskId: w.taskId } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "task_cancelled", taskId: w.taskId } }],
              outboxCmds: [],
              cancelledAttempts: [],
              timers: [],
            };

          case "ApprovalExpired":
            return {
              nextState: { tag: "TimedOut", value: { taskId: w.taskId, reason: "approval_expired" } },
              entered: true,
              emits: [{ kind: "Host.log", payload: { event: "approval_expired", taskId: w.taskId } }],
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
