import type { SqliteGammaStore } from "./sqlite-store.ts";
import type { OutboxClaim } from "./types.ts";

// All runners on one store share this volatile knowledge. Opening a store
// after a crash starts empty, leaving only durable ownership and leases.
const local = new WeakMap<SqliteGammaStore, Set<string>>();

function key(id: string, attempt: number, generation: number): string {
  return JSON.stringify([id, attempt, generation]);
}

export function executing(store: SqliteGammaStore, id: string, attempt: number, generation: number): boolean {
  return local.get(store)?.has(key(id, attempt, generation)) ?? false;
}

// Reserve every sibling synchronously, before an adapter can reenter the runner.
export function reserve(store: SqliteGammaStore, claim: OutboxClaim): () => void {
  let active = local.get(store);
  if (!active) local.set(store, active = new Set());
  const token = key(claim.instanceId, claim.attemptId, claim.claimGen);
  active.add(token);
  return () => {
    active.delete(token);
    // A rejection leaves no committed reply to trigger the next scan.
    changed(store);
  };
}

const listeners = new WeakMap<SqliteGammaStore, Set<() => void>>();

export function subscribe(store: SqliteGammaStore, nudge: () => void): () => void {
  let set = listeners.get(store);
  if (!set) listeners.set(store, set = new Set());
  set.add(nudge);
  return () => { set.delete(nudge); };
}

// Internal listeners only queue work. Never execute a handler inside a commit.
export function changed(store: SqliteGammaStore): void {
  listeners.get(store)?.forEach(nudge => nudge());
}
