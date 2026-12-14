// High-level bindings for compiled, keyed tasks. Host and CLI share this code.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { MachineClientOptions } from "./client.ts";
import type { GammaRunner } from "./runner.ts";
import { SqliteGammaStore, type TraceStep } from "./sqlite-store.ts";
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
  const copy = structuredClone(args);
  if (Object.getPrototypeOf(copy) !== Object.prototype) throw new TypeError("Expected a request object");
  if (Object.keys(copy).length !== Object.keys(schema).length) throw new TypeError("Unexpected request fields");
  for (const [key, type] of Object.entries(schema)) {
    const value = (copy as Record<string, unknown>)[key];
    if (!Object.hasOwn(copy, key) || !(type === "integer" || type === "natural"
      ? Number.isSafeInteger(value) && (type !== "natural" || Number(value) >= 0)
      : typeof value === type)) throw new TypeError("Invalid request field " + key);
    // JSON storage canonicalizes negative zero. Compare the exact persisted form.
    if (Object.is(value, -0)) (copy as Record<string, unknown>)[key] = 0;
  }
  return copy;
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
  const active = new Map<string, Promise<unknown>>();

  function checkOpen() {
    if (closed) throw new Error("Service is closed");
  }

  // One in-flight pump per instance. A hung adapter must not stop other tickets.
  function scan(): Promise<unknown>[] {
    const jobs = [];
    for (const d of drivers) {
      for (const id of store.listActiveInstanceIds(d.name)) {
        if (active.has(id) || store.deriveWake(id).kind !== "RunnableNow") continue;
        const job = d.pump(id).finally(() => active.delete(id));
        active.set(id, job);
        jobs.push(job);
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
            const prior = store.db.prepare("SELECT context_json FROM envelopes WHERE id = ?").get(key);
            if (!prior) {
              client.runner.create(key, complete);
              return;
            }
            store.assertOwner(key, task.machine.name);
            if (!isDeepStrictEqual(JSON.parse(String(prior.context_json)), complete)) throw new RequestConflictError();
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
        await Promise.allSettled([...drivers.map(d => d.close()), ...active.values()]);
      } finally {
        store.close();
        lock?.close();
      }
    },
  });
}
