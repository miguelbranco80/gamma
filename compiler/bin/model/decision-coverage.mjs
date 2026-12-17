// The solver only sees the routes it receives. Check the whole list
// against a second traversal of lowered decisions before allowing any
// analysis to use a route, including a branch with an unsatisfiable guard.
import { same } from "./load.mjs";

export class CoverageError extends Error {}
function check(condition,message) {
  if (!condition) throw new CoverageError("Decision coverage mismatch · "+message);
}
function guarded(s) {
  check(typeof s==="string" && s.length,"missing request or reply condition");
  return s!=="true";
}

export function checkDecisions(plan,receipts=false) {
  const {coverage,handlers} = plan;
  check(Array.isArray(handlers) && handlers.length && Array.isArray(coverage) &&
    handlers.length===coverage.length,"missing or extra handler");
  let commit=0;
  for (const [index,h] of handlers.entries()) {
    const entry = coverage[index];
    const at = (h.from ? h.from+" on "+h.event : "init")+" L"+h.line;
    check(Array.isArray(entry) && entry.length===6 && same(entry.slice(0,5),
      [h.from,h.event,h.line,h.ambient?.bind,h.ambient?.cancel]),"handler or attempt use at "+at);
    const expected = entry[5];
    check(Array.isArray(expected) && expected.length && Array.isArray(h.routes),"missing exits at "+at);
    let offset=0;
    for (const shape of expected) {
      const first = h.routes[offset];
      const parts = first?.partition===undefined ? 1 : first.partition?.[1];
      check(Number.isSafeInteger(parts) && parts>=1 && offset+parts<=h.routes.length &&
        (parts===1 || receipts),"missing exit or receipt alternatives at "+at);
      for (let i=0;i<parts;i++) {
        const r = h.routes[offset++];
        check(r.commit===commit && (parts===1 ? r.partition===undefined :
          typeof r.variant?.tag==="string" && same(r.partition,[i,parts])),"missing or repeated exit at "+at);
        check(Array.isArray(r.sends) && Array.isArray(r.localReplies),"missing effects at "+at);
        const issued = r.sends.map(s=>[s.operation,s.kind,s.line,guarded(s.when)]);
        check(same([r.to,r.entered,r.line,issued,r.localReplies.map(guarded)],shape),
          "entry, destination or effects at "+at);
      }
      commit++;
    }
    check(offset===h.routes.length,"extra exit at "+at);
  }
  // Keep the existing scalar reader interface. Discard the inventory
  // only after consuming it in full.
  delete plan.coverage;
  for (const h of handlers) for (const r of h.routes) {
    delete r.commit;
    delete r.partition;
  }
}
