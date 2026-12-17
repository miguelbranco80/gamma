// High-level bindings for compiled, keyed tasks. Host and CLI share this code.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { MachineClientOptions } from "./client.ts";
import { snapshotValue } from "./protocol.ts";
import type { GammaRunner } from "./runner.ts";
import { SqliteGammaStore, type SqliteStoreOptions, type TraceStep } from "./sqlite-store.ts";
import { InstanceNotFoundError, ShutdownAbortError, type MachineDefinition, type StateTag } from "./types.ts";

interface AdapterList {
  readonly operations?: readonly (readonly [string, string])[];
}

export interface CompiledProgram<S extends StateTag, A, O extends StateTag, C, E> extends AdapterList {
  readonly machine: MachineDefinition<S, A, O, C>;
  create(opts: MachineClientOptions<E>): {
    readonly runner: GammaRunner<S, A>;
    close(): Promise<void>;
  };
}

export interface ServiceOptions<E> {
  readonly db: string;
  readonly externals: E;
  readonly onTrace?: (trace: Omit<TraceStep, "stateValue">) => void;
  readonly verifyContext?: SqliteStoreOptions["verifyContext"];
  readonly enforceClockOrder?: SqliteStoreOptions["enforceClockOrder"];
  readonly onError?: (error: unknown) => void;
  readonly pollMs?: number;
}

export class RequestConflictError extends Error {
  constructor() {
    super("A different request already owns this ticket");
    this.name = "RequestConflictError";
  }
}

export class RecoveryOwnerError extends Error {
  constructor() {
    super("Another recovery owner is active for this database");
    this.name = "RecoveryOwnerError";
  }
}

interface Driver {
  readonly name: string;
  pump(id: string): Promise<unknown>;
  close(): Promise<void>;
  flush?(): string | null;
}

type Scalar = "string" | "boolean" | "integer" | "natural";

// The process keeps a write lock in a separate SQLite file. A crash releases
// the OS lock. Main-database transactions remain short and can be inspected.
function ownership(db: string): DatabaseSync | undefined {
  if (db === ":memory:") return;
  const lock = new DatabaseSync(realpathSync(db) + ".owner.sqlite");
  try {
    lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    return lock;
  } catch (error) {
    lock.close();
    if (error instanceof Error && "errcode" in error && error.errcode === 5) throw new RecoveryOwnerError();
    throw error;
  }
}

function textId(id: string): void {
  if (typeof id !== "string" || !id.length) throw new TypeError("A nonempty scope and request ID are required");
}

function input<T extends object>(args: T, schema: Readonly<Record<string, Scalar>>): T {
  if (!args || typeof args !== "object" || Array.isArray(args)) throw new TypeError("Expected a request object");
  const copy = snapshotValue(args);
  if (Object.getPrototypeOf(copy) !== Object.prototype) throw new TypeError("Expected a request object");
  if (Object.keys(copy).length !== Object.keys(schema).length) throw new TypeError("Unexpected request fields");
  for (const [key, type] of Object.entries(schema)) {
    const value = (copy as Record<string, unknown>)[key];
    if (!Object.hasOwn(copy, key) || !(type === "integer" || type === "natural"
      ? Number.isSafeInteger(value) && (type !== "natural" || Number(value) >= 0)
      : typeof value === type)) throw new TypeError("Invalid request field " + key);
  }
  return copy;
}

// A compiled task suspends at one await. Losing its only command or local
// caller address leaves a well-typed, permanently pending public ticket.
function validateTickets(store: SqliteGammaStore, machine: string, key: string, withWriter: boolean) {
  const commands = store.db.prepare(`SELECT COUNT(*) AS n FROM outbox
    WHERE instance_id = ? AND status IN ('Pending', 'Dispatched')`);
  const calls = withWriter && store.db.prepare("SELECT COUNT(*) AS n FROM local_calls WHERE caller = ? AND answer_json IS NULL");
  for (const row of store.db.prepare(`SELECT id, context_json, is_terminal FROM envelopes
      JOIN machine_owners ON instance_id = id WHERE machine_name = ?`).iterate(machine)) {
    const id = String(row.id);
    const pair: unknown = JSON.parse(id);
    const context = JSON.parse(String(row.context_json));
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(x => typeof x === "string" && x.length > 0) ||
        JSON.stringify(pair) !== id || !Object.hasOwn(context, key) || context[key] !== id) {
      throw new Error("Saved ticket does not match its request identity");
    }
    const waits = Number(commands.get(id)!.n) + (calls ? Number(calls.get(id)!.n) : 0);
    if (waits !== (row.is_terminal === 1 ? 0 : 1)) {
      throw new Error("Saved ticket has an inconsistent number of outstanding requests");
    }
  }
}

export function openTaskService<
  S extends StateTag, A extends object, O extends StateTag, C, E, K extends keyof A & string,
  V extends Record<string, (snapshot: S) => unknown>,
>(
  task: CompiledProgram<S, A, O, C, E> & {
    readonly key: K;
    readonly inputs: Readonly<Record<string, Scalar>>;
    readonly views: V;
    readonly cancelAt?: string;
  },
  options: ServiceOptions<E> & { writer?: AdapterList },
  connect?: (store: SqliteGammaStore) => Driver,
) {
  if (!!connect !== !!options.writer) throw new TypeError("Writer configuration disagrees with task");
  const adapters = options.externals as Record<string, Record<string, unknown>>;
  for (const [name, op] of [...(task.operations ?? []), ...(options.writer?.operations ?? [])]) {
    if (typeof adapters?.[name]?.[op] !== "function") throw new TypeError("Missing adapter " + name + "." + op);
  }
  const problem = (error: unknown) => {
    if (error instanceof ShutdownAbortError) return;
    try {
      if (options.onError) options.onError(error);
      else console.error("Gamma recovery:", error);
    } catch { /* observers do not decide transitions */ }
  };
  const store = new SqliteGammaStore({
    dbPath: options.db, bootId: randomUUID(), onTraceError: problem,
    verifyContext: options.verifyContext,
    enforceClockOrder: options.enforceClockOrder,
    onTrace: options.onTrace && (({ stateValue: _, ...event }) => options.onTrace?.(event)),
  });
  let lock: DatabaseSync | undefined;
  let writer: Driver | undefined;
  try {
    lock = ownership(options.db);
    store.withTransaction(() => {
      if (store.db.prepare(`SELECT 1 FROM envelopes LEFT JOIN machine_owners ON id = instance_id
          WHERE machine_name IS NULL LIMIT 1`).get()) throw new Error("Identify legacy instance owners before opening a service");
      writer = connect?.(store);
      if (store.db.prepare(`SELECT 1 FROM machine_owners WHERE machine_name NOT IN (?, ?) LIMIT 1`)
          .get(task.machine.name, writer?.name ?? task.machine.name)) throw new Error("Database belongs to another service");
      store.upgrade(task.machine);
      validateTickets(store, task.machine.name, task.key, !!writer);
    });
  } catch (error) {
    store.close();
    lock?.close();
    throw error;
  }
  const client = task.create({ db: store, externals: options.externals });
  const drivers: Driver[] = [{
    name: task.machine.name,
    pump: id => client.runner.pump(id),
    close: () => client.close(),
  }];
  if (writer) drivers.push(writer);
  let closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const active = new Set<Promise<unknown>>();

  function checkOpen() {
    if (closed) throw new Error("Service is closed");
  }

  // The store excludes individual live calls. A timer or an independent
  // command on the same instance can still be runnable on the next poll.
  function scan(): Promise<unknown>[] {
    // Return scan errors alongside the work already started. Throwing here
    // would discard those promises before tick or step can observe them.
    const jobs: Promise<unknown>[] = [];
    for (const d of drivers) {
      if (closed) break;
      let ids;
      try { ids = store.listActiveInstanceIds(d.name); }
      catch (error) { jobs.push(Promise.reject(error)); continue; }
      for (const id of ids) {
        if (closed) break;
        try {
          if (store.deriveWake(id).kind !== "RunnableNow") continue;
          const job = d.pump(id).finally(() => active.delete(job));
          active.add(job);
          jobs.push(job);
        } catch (error) { jobs.push(Promise.reject(error)); }
      }
    }
    return jobs;
  }

  function tick() {
    if (closed) return;
    try {
      writer?.flush?.();
      for (const job of scan()) void job.catch(problem);
    } catch (err) { problem(err); }
  }

  function get(id: string) {
    checkOpen();
    store.assertOwner(id, task.machine.name);
    const state = client.runner.getState(id);
    if (!state) throw new InstanceNotFoundError(id);
    return state.state;
  }

  function ticket(scope: string, id: string) {
    const key = JSON.stringify([scope, id]);
    return Object.freeze({
      id,
      status<B extends keyof V & string>(version: B): ReturnType<V[B]> {
        if (!Object.hasOwn(task.views, version)) throw new TypeError("Unknown view " + version);
        return task.views[version]!(get(key)) as ReturnType<V[B]>;
      },
      cancel(): boolean {
        checkOpen();
        return store.withTransaction(() => {
          if (!task.cancelAt || get(key).tag !== task.cancelAt) return false;
          return client.runner.dispatch(key, { kind: "Cancel" }).accepted;
        });
      },
    });
  }

  return Object.freeze({
    for(scope: string) {
      textId(scope);
      return Object.freeze({
        submit(id: string, args: Omit<A, K>) {
          checkOpen();
          textId(id);
          const key = JSON.stringify([scope, id]);
          const complete = { ...input(args, task.inputs), [task.key]: key } as A;
          store.withTransaction(() => {
            const prior = store.db.prepare("SELECT 1 FROM envelopes WHERE id = ?").get(key);
            if (!prior) {
              client.runner.create(key, complete);
              return;
            }
            store.assertOwner(key, task.machine.name);
            if (!isDeepStrictEqual(store.getContext(key), complete)) throw new RequestConflictError();
          });
          return ticket(scope, id);
        },
        resume(id: string) {
          textId(id);
          get(JSON.stringify([scope, id]));
          return ticket(scope, id);
        },
      });
    },
    start(): void {
      checkOpen();
      if (timer !== undefined) return;
      timer = setInterval(tick, Math.max(1, options.pollMs ?? 25));
      tick();
    },
    // Deterministic, operator-driven execution for tests and controlled recovery.
    async step(): Promise<number> {
      checkOpen();
      if (timer !== undefined || active.size) throw new Error("Recovery is already running");
      const results = await Promise.allSettled(scan());
      const failed = results.find(r => r.status === "rejected");
      if (failed) throw failed.reason;
      return results.length;
    },
    flush(): boolean {
      checkOpen();
      if (timer !== undefined || active.size) throw new Error("Recovery is already running");
      return !!writer?.flush?.();
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (timer !== undefined) clearInterval(timer);
      try {
        await Promise.allSettled([...drivers.map(d => d.close()), ...active]);
      } finally {
        store.close();
        lock?.close();
      }
    },
  });
}
