// Read the generated wire shapes without changing any runtime checks.
// In particular, an existing "enforce" rule still runs inside SQLite.
import { defineProtocol as protocol } from "../../../runtime/src/index.ts";
export * from "../../../runtime/src/index.ts";

const layouts = new WeakMap();
export function defineProtocol(layout) {
  const result = protocol(layout);
  layouts.set(result, layout);
  return result;
}
export const layoutOf = protocol => layouts.get(protocol);
