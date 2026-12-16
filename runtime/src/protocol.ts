import type { InboundEvent, OutboxClaim, OutboxIntent, ReplyRequest, SendReply, StateTag, StepResult } from "./types.ts";

import type { QueuePrefix } from "./local.ts";

interface Fields { readonly [field: string]: Shape }
interface Variants { readonly [tag: string]: Shape | null }

type Shape =
  | string
  | readonly ["record", Fields]
  | readonly ["variants", Variants]
  | readonly ["Option" | "List" | "Set", Shape]
  | readonly ["Result" | "Map", Shape, Shape]
  | readonly ["refined", Shape, (value: unknown) => unknown];

type Operation =
  | { readonly mode: "emit"; readonly payload: Shape }
  | { readonly mode: "read" | "write" | "local"; readonly payload: Shape; readonly replies: Variants };

interface Rule {
  readonly name: string;
  readonly line: number;
  readonly operation: string;
  readonly reply?: string;
  readonly from?: string;
  test(context: unknown, request: unknown, value: unknown, queue?: QueuePrefix): boolean;
}

export class ContractError extends Error {
  constructor(rule: Rule) {
    super("Contract " + rule.name + " failed on " + rule.operation +
      (rule.reply ? "::" + rule.reply : "") + " at line " + rule.line);
    this.name = "ContractError";
  }
}

interface Layout {
  readonly rules?: readonly Rule[];
  readonly types: Fields;
  readonly args: Fields;
  readonly context: Fields;
  readonly events: Variants;
  readonly states: Readonly<Record<number, Variants>>;
  readonly operations: Readonly<Record<string, Operation>>;
}

/** Use one zero, as in Gamma arithmetic and the JSON rows SQLite reads.
 * Snapshot first so a host getter is read once and its data stays owned
 * by the caller. Validation must still see fractions, NaN and extra keys. */
export function snapshotValue<T>(value: T): T {
  if (value === 0) return 0 as T;
  if (!value || typeof value !== "object") return value;
  const data = structuredClone(value);
  const pending: object[] = [data];
  const seen = new Set<object>();
  for (const item of pending) {
    if (seen.has(item)) continue;
    seen.add(item);
    // Leave unsupported host objects to the shape checks. In particular
    // do not write to typed arrays that might alias a shared buffer.
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype) continue;
    const fields = item as Record<string, unknown>;
    for (const key of Object.keys(fields)) {
      const v = fields[key];
      if (Object.is(v, -0)) fields[key] = 0;
      else if (v && typeof v === "object") pending.push(v);
    }
  }
  return data;
}

/** Gamma values have already passed shape validation. Records compare by
 * field, sequences by position and integers by value (including -0). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const fields = Object.keys(left);
  return fields.length === Object.keys(right).length &&
    fields.every(k => Object.hasOwn(right, k) && sameValue(left[k], right[k]));
}

export class ProtocolError extends TypeError {
  readonly path: string;
  constructor(path: string, expected: string) {
    super("Invalid " + path + ", expected " + expected);
    this.name = "ProtocolError";
    this.path = path;
  }
}

function fail(path: string, expected: string): never {
  throw new ProtocolError(path, expected);
}

function object(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(path, "a plain record");
  return value as Record<string, unknown>;
}

/** Emitted at the actual close site, including aliases and nested branches.
 * SQLite supplies the retired request. Pure decision models must supply the
 * corresponding pending command themselves. Never compare two missing keys. */
export function assertClose(event: InboundEvent, request: ReplyRequest | undefined, handle: unknown, field: string, param: string): void {
  const path = event.kind + " close";
  if (!request || request.kind !== event.kind.split("::")[0] || event.timerId !== undefined ||
      !Number.isSafeInteger(request.attemptId) || request.attemptId < 1 || request.attemptId !== event.attemptId ||
      !Number.isSafeInteger(request.claimGen) || request.claimGen < 1 || request.claimGen !== event.claimGen) {
    fail(path, "the matching outbox request, attempt and claim generation");
  }
  const source = object(request.payload, path + " request");
  const target = object(handle, path + " handle");
  const key = source[param];
  if (!Object.hasOwn(source, param) || !Object.hasOwn(target, field) || target[field] !== key ||
      !(typeof key === "string" || typeof key === "boolean" || Number.isSafeInteger(key))) {
    fail(path, "handle." + field + " to match request." + param);
  }
}

/** Check the same declared shapes at admission, persistence and delivery.
 * Exact record keys prevent JSON serialization from silently dropping fields.
 * Callers decode external data into detached values before passing it here. */
export function defineValues(types: Fields) {
  function record(fields: Fields, value: unknown, path: string) {
    const obj = object(value, path);
    for (const [key, type] of Object.entries(fields)) {
      if (!Object.hasOwn(obj, key)) fail(path + "." + key, "a required field");
      check(type, obj[key], path + "." + key);
    }
    if (Object.keys(obj).length !== Object.keys(fields).length) fail(path, "only declared fields");
  }

  function variant(types: Variants, value: unknown, path: string) {
    const obj = object(value, path);
    const tag = obj.tag;
    if (typeof tag !== "string" || !Object.hasOwn(obj, "tag") || !Object.hasOwn(types, tag)) fail(path, "a declared tag");
    const type = types[tag];
    if (type != null) {
      if (!Object.hasOwn(obj, "value")) fail(path + "." + tag, "a payload");
      check(type, obj.value, path + "." + tag);
    }
    if (Object.keys(obj).length !== (type == null ? 1 : 2)) fail(path, "the declared variant fields");
  }

  function check(type: Shape, value: unknown, path: string): void {
    if (typeof type === "string") {
      switch (type) {
        case "String": if (typeof value === "string") return; break;
        case "Bool": if (typeof value === "boolean") return; break;
        case "Int": case "Instant": if (Number.isSafeInteger(value)) return; break;
        case "AttemptId": case "Nat": case "Duration":
          if (Number.isSafeInteger(value) && Number(value) >= 0) return;
          break;
        default:
          if (!Object.hasOwn(types, type)) fail(path, "a known type");
          return check(types[type]!, value, path);
      }
      fail(path, type);
    }
    switch (type[0]) {
      case "record": return record(type[1], value, path);
      case "variants": return variant(type[1], value, path);
      case "Option": return variant({ None: null, Some: type[1] }, value, path);
      case "Result": return variant({ Ok: type[1], Err: type[2] }, value, path);
      case "List": case "Set": case "Map": {
        if (!Array.isArray(value)) fail(path, type[0]);
        for (let n = 0; n < value.length; n++) {
          const v = value[n], at = path + "[" + n + "]";
          if (type[0] === "Map") {
            if (!Array.isArray(v) || v.length !== 2) fail(at, "a key and value");
            check(type[1], v[0], at + ".key");
            check(type[2], v[1], at + ".value");
          } else check(type[1], v, at);
        }
        return;
      }
      case "refined": {
        // Generated integer assertions already include the domain check.
        // Preserve their public RefinementError for an invalid numeric input.
        const numeric = type[1] === "Int" || type[1] === "Nat";
        if (!numeric) check(type[1], value, path);
        type[2](value);
        if (numeric) check(type[1], value, path);
        return;
      }
    }
  }

  return {
    types, record, variant, check,
    value<T>(type: Shape, value: T, path: string): T {
      // Snapshot data before validation. A JavaScript caller may supply
      // getters which return different values on subsequent reads.
      const data = snapshotValue(value);
      check(type, data, path);
      return data;
    },
  };
}

export function defineProtocol(layout: Layout) {
  const { record, variant, check } = defineValues(layout.types);

  function operation(kind: string) {
    if (!Object.hasOwn(layout.operations, kind)) fail(kind, "a declared operation");
    return layout.operations[kind]!;
  }

  function state(version: number, snapshot: StateTag) {
    const shapes = layout.states[version];
    if (!shapes) fail("schema", "a supported version");
    variant(shapes, snapshot, "state v" + version);
  }

  // The compiler emits pure predicates. Recheck the request at delivery too,
  // using the persisted payload from the same attempt as the reply.
  function exchange(kind: string, subject: unknown, ctx: unknown, result?: SendReply, queue?: QueuePrefix) {
    const op = operation(kind);
    check(op.payload, subject, kind);
    if (result) {
      if (op.mode === "emit" || !Object.hasOwn(op.replies, result.tag)) fail(kind, "a declared reply");
      const type = op.replies[result.tag];
      if (type != null) check(type, result.value, kind + "::" + result.tag);
    }
    if (!layout.rules?.length) return;
    record(layout.context, ctx, "context");
    for (const rule of layout.rules) {
      if (rule.operation !== kind || (rule.reply !== undefined && rule.reply !== result?.tag)) continue;
      if (rule.from) {
        const source = operation(rule.from);
        if (source.mode !== "local" || queue?.operation !== rule.from) throw new ContractError(rule);
        check(source.payload, queue.head, rule.from);
        check(["Option", source.payload], queue.tail, rule.from);
      }
      if (rule.test(ctx, subject, result?.value, queue) !== true) throw new ContractError(rule);
    }
  }

  function command(cmd: OutboxIntent | OutboxClaim, ctx?: unknown, queue?: QueuePrefix) {
    const op = operation(cmd.kind);
    if (op.mode !== (cmd.readonly ? "read" : "write")) fail(cmd.kind, "the declared send mode");
    if (!Number.isSafeInteger(cmd.timeoutMs) || cmd.timeoutMs < 1 || cmd.timeoutMs > 2147483647) {
      fail(cmd.kind + ".timeout", "a valid Node timer in milliseconds");
    }
    // The compiler pairs safe_until with the runner-only Expired reply.
    // A missing date would let a restored request bypass the expiry check.
    const expiry = Object.hasOwn(op.replies, "Expired");
    if (expiry !== (cmd.safeUntilMs != null)) {
      fail(cmd.kind + ".safe_until", expiry ? "a required dispatch cutoff" : "no dispatch cutoff");
    }
    if (expiry) check("Instant", cmd.safeUntilMs, cmd.kind + ".safe_until");
    exchange(cmd.kind, cmd.payload, ctx, undefined, queue);
  }

  return {
    state, command, exchange, guarded: !!layout.rules?.length,
    arguments(args: unknown) { record(layout.args, args, "arguments"); },
    context(ctx: unknown) { record(layout.context, ctx, "context"); },
    reply(kind: string, result: SendReply) {
      const op = operation(kind);
      if (op.mode !== "read" && op.mode !== "write") fail(kind, "an external call");
      variant(op.replies, result, kind);
      if (result.tag === "Expired") fail(kind, "expiry decided by the runner");
    },
    event(event: InboundEvent) {
      if (event.timerId !== undefined) return; // The store checks deadline, name and timer ID.
      const [kind, reply] = event.kind.split("::");
      let variants = layout.events;
      if (reply !== undefined) {
        const op = operation(kind!);
        if (op.mode === "emit") fail(kind!, "a request");
        variants = op.replies;
      }
      const tag = reply ?? kind!;
      if (!Object.hasOwn(variants, tag)) fail(event.kind, "a declared event");
      const type = variants[tag];
      if (type != null) check(type, event.payload, event.kind);
      else if (event.payload !== undefined && reply !== "Expired" && reply !== "UncertainCrash") {
        fail(event.kind, "no payload");
      }
    },
    decision(version: number, step: StepResult<StateTag>, ctx?: unknown, queue?: QueuePrefix) {
      state(version, step.nextState);
      for (const cmd of step.outboxCmds) command(cmd, ctx, queue);
      for (const emit of step.emits) {
        const op = operation(emit.kind);
        if (op.mode !== "emit") fail(emit.kind, "an emit");
        exchange(emit.kind, emit.payload, ctx);
      }
      for (const item of step.transfers ?? []) {
        const op = operation(item.operation);
        if (op.mode !== "local") fail(item.operation, "a local transfer");
        const tag = Object.keys(op.replies)[0]!;
        if (op.replies[tag] == null) fail(item.operation, "one local reply type");
        exchange(item.operation, item.subject, ctx, item.kind === "reply" ? { tag, value: item.value } : undefined);
      }
    },
  };
}

export type Protocol = ReturnType<typeof defineProtocol>;
