// Keep the theorem types and the history definition separate from the
// tactics that prove them. Check source and archive bytes independently.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { claims, controls } from "../04-bench/request-proofs/claims.mjs";

const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const folder = "04-bench/request-proofs";
const approved = {
  claims: "f29c397f8150c9b60e2b62b43f19768fadea8399fe628443c9ab0c1c6c456717",
  history: "d5aa24deb7a8ded17db4c5af5d41d2105284ccbe09d9044552f0c0da92d3a4e5",
};
const source = key => key.startsWith("Repository.") ? "exp5-publish/indexer.gamma" :
  /^(Catalog|Objects)\./.test(key) ? "exp5-publish/publish.gamma" : "exp2-payout/payout.gamma";

export function requestEvidence(dir) {
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  const complete = (rows, expected) => isDeepStrictEqual(rows.map(r => r.id).sort(), Object.keys(expected).sort());
  const exact = (entry, names) => entry.source === source(entry.target) &&
    entry.proofHash === hash(join(dir, entry.id, "Request.lean")) &&
    isDeepStrictEqual(entry.proofs.map(p => p.name).sort(), names.sort()) &&
    entry.proofs.every(p => p.axioms.every(a => a === "propext"));
  const ok = report.ok && /version 4\.22\.0\b/.test(report.lean) &&
    complete(report.checked, claims) && complete(report.controls, controls) &&
    approved.claims === report.claims && report.claims === hash(join(folder, "claims.mjs")) &&
    approved.history === report.history && report.history === hash(join(folder, "History.lean.in")) &&
    report.checked.every(e => e.target === e.id && exact(e, Object.keys(claims[e.id])) &&
      e.sourceHash === hash(join("04-bench", e.source))) &&
    report.controls.every(e => e.target === controls[e.id].target && exact(e, [e.id]) &&
      e.rejected === "reject_" + e.id && e.rejectionHash === hash(join(dir, e.target, e.id + ".lean")));
  return { name: "Request proof sources, theorem types and counterexamples", ok, checks: report.checked.length,
    goals: report.checked.reduce((n, e) => n + e.proofs.length, 0), controls: report.controls.length };
}
