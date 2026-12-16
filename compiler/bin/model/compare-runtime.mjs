// Capture the compiler's wire descriptions for differential exploration.
// Keep generated type and refinement checks, omit owner-authored rules from
// BOTH programs. Never imported by normal builds, runners or deployments.
import { defineProtocol as protocol } from "../../../runtime/src/index.ts";
export * from "../../../runtime/src/index.ts";

const metadata = new WeakMap();
export function defineProtocol({ rules = [], ...layout }) {
  const result = protocol(layout);
  const replyRules = rules.filter(r => r.reply).map(({ name, operation, reply, line }) =>
    ({ name, target: operation + "::" + reply, line }));
  metadata.set(result, { layout, ignored: rules.length, replyRules });
  return result;
}
export const describe = result => metadata.get(result);
