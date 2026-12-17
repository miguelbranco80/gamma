// A command with an Expired reply must carry a cutoff, and a command
// without that reply cannot carry one (runtime/src/protocol.ts). This
// describes a committed request selected by the managed worker. It
// does not assume the application will issue or keep such a request.
import {hash,same} from "./load.mjs";

const stamp=(digest,rows)=>hash(JSON.stringify([digest,rows]));

export function writeDispatch({machine,layout,info}) {
  const rows=[];
  for (const [operation,op] of Object.entries(layout.operations)) {
    if (op.mode!=="write") continue;
    const keys=Object.keys(op.replies).sort();
    const prefix=operation+"::";
    const emitted=[...machine.inputs.replies].filter(x=>x.startsWith(prefix)).map(x=>x.slice(prefix.length)).sort();
    // Both the executable protocol and the worker input inventory must
    // agree on which replies can occur on this exact route.
    if (!same(keys,emitted) || !keys.includes("UncertainCrash")) return;
    rows.push({operation,replies:keys});
  }
  if (rows.length) return {digest:info.digest,rows,evidence:stamp(info.digest,rows)};
}

export function dispatchRules(input,digest,routes) {
  const rows=input?.rows;
  if (!routes.length || !digest || input?.digest!==digest || !Array.isArray(rows) ||
      input.evidence!==stamp(digest,rows) || rows.length!==routes.length ||
      new Set(rows.map(r=>r.operation)).size!==rows.length) return;
  const cutoff=[], undated=[];
  for (const {operation} of routes) {
    const replies=rows.find(r=>r.operation===operation)?.replies;
    if (!replies?.includes("UncertainCrash")) return;
    (replies.includes("Expired") ? cutoff : undated).push(operation);
  }
  return {requires:input.evidence,undated,cutoff};
}

export function dispatchLines(rule) {
  if (!rule) return [];
  const lines=["On a new boot with the original store, follow one live write. Assume its pump runs without interruption or error."];
  if (rule.undated.length) lines.push(rule.undated.join(", ")+" · no dispatch cutoff. A pending write still current at handoff starts the adapter.");
  if (rule.cutoff.length) lines.push(rule.cutoff.join(", ")+" · a pending write still current at handoff starts only before safe_until. At or after it, Expired.");
  lines.push("The managed client's timeout starts at dispatch, so waiting in the queue does not consume it.",
    "An abandoned write claim takes UncertainCrash without another call for that attempt. The recipient might have saved it or seen nothing.");
  return lines;
}
