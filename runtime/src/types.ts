// Core types for the `@gamma/runtime` transactional-outbox SQLite runner.
// Used identically by `ts-baseline` and compiled `.gamma` machines.

export type AttemptId = number;
export type ClaimGen = number;

/**
 * Built-in tagged Option<T> matching γ's OR-type representation (`None | Some(T)`).
 * Survives JSON serialization losslessly (including `List<Option<T>>` and `Option<Option<T>>`)
 * without JS `null` vs `undefined` corruption.
 */
export type Option<T> =
  | { readonly tag: "None" }
  | { readonly tag: "Some"; readonly value: T };

export const NONE: Option<never> = { tag: "None" };

export function some<T>(value: T): Option<T> {
  return { tag: "Some", value };
}

/**
 * Built-in tagged Result<T, E> matching γ's OR-type representation (`Ok(T) | Err(E)`).
 */
export type Result<T, E> =
  | { readonly tag: "Ok"; readonly value: T }
  | { readonly tag: "Err"; readonly value: E };

export function ok<T>(value: T): Result<T, never> {
  return { tag: "Ok", value };
}

export function err<E>(value: E): Result<never, E> {
  return { tag: "Err", value };
}

export interface TimerSpec {
  readonly name: string;
  /** Relative duration in ms from the commit timestamp `nowMs`, OR absolute timestamp when `absolute` is true. */
  readonly delayMs: number;
  readonly absolute?: boolean;
}

export interface OutboxIntent {
  /** Stable attempt ID allocated deterministically inside `step()` / `init()`. */
  readonly attemptId: AttemptId;
  readonly kind: string;
  readonly payload: unknown;
  readonly readonly: boolean;
  readonly timeoutMs: number;
  /** Optional absolute ms cutoff after which the outbox refuses to dispatch and returns `Expired`. */
  readonly safeUntilMs?: number;
}

export interface EmitCmd {
  readonly kind: string;
  readonly payload: unknown;
}

export interface StateTag {
  readonly tag: string;
}

export interface StepResult<S extends StateTag> {
  readonly transfers?: readonly import("./local.ts").LocalTransfer[];
  readonly nextState: S;
  /**
   * Explicit transition marker:
   * - `true`  (`enter`): resets timers, persists `timers`, replays `deferred_inbox` FIFO.
   * - `false` (`stay`):  preserves existing timers, does NOT replay `deferred_inbox`.
   */
  readonly entered: boolean;
  /** True when the current state deferred this event (`defer`) into `deferred_inbox`. */
  readonly deferred?: boolean;
  readonly emits: readonly EmitCmd[];
  readonly outboxCmds: readonly OutboxIntent[];
  readonly cancelledAttempts: readonly AttemptId[];
  readonly timers: readonly TimerSpec[];
}

export interface InboundEvent {
  readonly kind: string;
  readonly payload?: unknown;
  /** Optional idempotency ID for external caller deduplication. */
  readonly eventId?: string;
  /** Present when delivering a reply/expiry/crash for an outbox `send` command. */
  readonly attemptId?: AttemptId;
  /** Claim generation fencing token required to match the currently active `Dispatched` claim. */
  readonly claimGen?: ClaimGen;
  /** Present when delivering a persisted timer firing (ensures exact-once timer retirement). */
  readonly timerId?: number;
}

/** Request that the store retired for this delivery. Kept off InboundEvent
 * so a caller cannot supply evidence in a reply. */
export type ReplyRequest = Pick<OutboxClaim, "kind" | "attemptId" | "claimGen" | "payload">;

export interface MachineDefinition<
  S extends StateTag,
  InitArgs,
  OldS extends StateTag = S,
  Ctx = unknown,
> {
  readonly name: string;
  readonly version: number;
  readonly terminalTags: ReadonlySet<string>;
  readonly local?: import("./local.ts").LocalPort;
  readonly protocol?: import("./protocol.ts").Protocol;
  /** Replies whose close sites need the original request. */
  readonly keyedReplies?: ReadonlySet<string>;
  /** Compiled machines distinguish caller events from internal deliveries. */
  readonly inputs?: {
    readonly events: ReadonlySet<string>;
    readonly timers: ReadonlySet<string>;
    readonly replies: ReadonlySet<string>;
  };
  /** Decisions, excluding silent fallthroughs for unrelated scoped replies. */
  readonly source?: {
    readonly file: string;
    readonly init: number;
    /** A task exposes its return value even when it also declares views. */
    readonly task?: true;
    readonly states: Readonly<Record<string, {
      readonly line: number;
      readonly timer?: string;
      /** An explicit ignore of this state's own firing. */
      readonly ignoreTimer?: true;
      /** Only declared ignores, never fallthroughs for unrelated replies. */
      readonly ignoreReplies?: readonly string[];
      /** All paths handling this timer enter a state and start its clock afresh. */
      readonly needsActiveTimer?: true;
      readonly on: Readonly<Record<string, number>>;
      readonly defer: readonly string[];
    }>>;
  };
  /** Extract immutable instance context (from `machine Name(params...)`) persisted once on create(). */
  extractContext?(args: InitArgs): Ctx;
  init(args: InitArgs, allocAttemptId: () => AttemptId, nowMs: number, ctx: Ctx): StepResult<S>;
  step(state: S, event: InboundEvent, allocAttemptId: () => AttemptId, nowMs: number, ctx: Ctx, request?: ReplyRequest): StepResult<S>;
  migrate?(fromVersion: number, oldState: OldS, ctx: Ctx): S;
}

export interface DurableAcceptance<S extends StateTag> {
  readonly accepted: boolean;
  readonly duplicate: boolean;
  readonly deferred: boolean;
  readonly version: number;
  readonly state: S;
  readonly emits: readonly EmitCmd[];
}

export type WakeStatus =
  | { readonly kind: "RunnableNow"; readonly reason: string }
  | { readonly kind: "DueAt"; readonly dueAtMs: number; readonly timerName: string }
  | { readonly kind: "Blocked" };

export interface OutboxClaim {
  readonly instanceId: string;
  readonly attemptId: AttemptId;
  readonly claimGen: ClaimGen;
  readonly kind: string;
  readonly payload: unknown;
  readonly readonly: boolean;
  readonly timeoutMs: number;
  readonly safeUntilMs: number | null;
}

export interface SendReply {
  readonly tag: string;
  readonly value?: unknown;
}

export interface RunnerEffects {
  execEmit(cmd: EmitCmd): void;
  execSend(claim: OutboxClaim): Promise<SendReply>;
}

export interface PumpStats {
  readonly timersFired: number;
  readonly abandonedRecovered: number;
  readonly intentsDispatched: number;
  readonly intentsExpired: number;
}

export interface DispatchOptions {
  /** Optional caller idempotency key (`consumed_events`). */
  readonly eventId?: string;
}

export interface MachineSnapshot<S extends StateTag> {
  readonly version: number;
  readonly schemaVer: number;
  readonly state: S;
  readonly wake: WakeStatus;
}

/**
 * Execution context passed to generated typed `external` `send` handlers.
 * `signal` fires automatically on EITHER the `.gamma` per-send `timeout` OR graceful `client.close()`.
 */
export interface SendContext {
  readonly instanceId: string;
  readonly attemptId: AttemptId;
  readonly claimGen: ClaimGen;
  readonly timeoutMs: number;
  readonly safeUntilMs: number | null;
  readonly signal: AbortSignal;
  readonly isShuttingDown: () => boolean;
}

export class InstanceAlreadyExistsError extends Error {
  readonly instanceId: string;
  constructor(instanceId: string) {
    super(`Machine instance already exists: ${instanceId}`);
    this.name = "InstanceAlreadyExistsError";
    this.instanceId = instanceId;
  }
}

export class InstanceNotFoundError extends Error {
  readonly instanceId: string;
  constructor(instanceId: string) {
    super(`Machine instance not found: ${instanceId}`);
    this.name = "InstanceNotFoundError";
    this.instanceId = instanceId;
  }
}

export class ShutdownAbortError extends Error {
  constructor() {
    super("External send aborted during graceful shutdown");
    this.name = "ShutdownAbortError";
  }
}

// Two Gamma records with equal fields can have different JavaScript
// insertion order. Keep that order out of the public failure message.
// Preserve arrays and the original error value, including shared objects.
function rejectedValue(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return JSON.stringify(value);
  const ordered = new WeakMap<object, object>();
  return JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    const prototype = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) return item;
    const known = ordered.get(item);
    if (known) return known;
    const fields = Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const record = Object.fromEntries(fields);
    ordered.set(item, record);
    return record;
  });
}

export class RefinementError extends Error {
  readonly typeName: string;
  readonly predicate: string;
  readonly value: unknown;
  constructor(typeName: string, predicate: string, value: unknown) {
    super(`Refinement check failed for ${typeName} (where ${predicate}): received ${rejectedValue(value)}`);
    this.name = "RefinementError";
    this.typeName = typeName;
    this.predicate = predicate;
    this.value = value;
  }
}
