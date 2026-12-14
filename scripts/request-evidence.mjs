// Keep the theorem types and the history definition separate from the
// tactics that prove them. Check source and archive bytes independently.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { cases, examples } from "../04-bench/request-proofs/cases.mjs";
import { claims, controls } from "../04-bench/request-proofs/claims.mjs";

const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
const folder = "04-bench/request-proofs";
const approved = {
  cases: "6ac299fda284622e7df71cdbd30132baa49d25ceedd3bc4ce397eb1a82e1aaa9",
  claims: "f29c397f8150c9b60e2b62b43f19768fadea8399fe628443c9ab0c1c6c456717",
  history: "d5aa24deb7a8ded17db4c5af5d41d2105284ccbe09d9044552f0c0da92d3a4e5",
};
const source = key => key.startsWith("Repository.") ? "exp5-publish/indexer.gamma" :
  /^(Catalog|Objects)\./.test(key) ? "exp5-publish/publish.gamma" : "exp2-payout/payout.gamma";

export function requestEvidence(dir) {
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  const complete = (rows, expected) => isDeepStrictEqual(rows.map(r => r.id).sort(), Object.keys(expected).sort());
  const compared = entry => {
    const read = name => readFileSync(join(dir, entry.id, name), "utf8");
    const results = JSON.parse(read("cases.json"));
    const inputs = results.map(({ message, accepted, ...input }) => input);
    const source = read("Request.lean").split("end Gamma\n")[0] + "end Gamma\n";
    return entry.cases === results.length && results.every(r => typeof r.accepted === "boolean") &&
      entry.accepted === results.filter(r => r.accepted).length && entry.accepted > 0 && entry.accepted < entry.cases &&
      isDeepStrictEqual(inputs, [...cases(entry.target)]) &&
      entry.comparisonHash === hash(join(dir, entry.id, "Cases.lean")) &&
      entry.casesHash === hash(join(dir, entry.id, "cases.json")) &&
      read("Cases.lean") === source + "\nopen Gamma\n\n" + examples(entry.target, results);
  };
  const exact = (entry, names) => entry.source === source(entry.target) &&
    compared(entry) && entry.proofHash === hash(join(dir, entry.id, "Request.lean")) &&
    isDeepStrictEqual(entry.proofs.map(p => p.name).sort(), names.sort()) &&
    entry.proofs.every(p => p.axioms.every(a => a === "propext"));
  const ok = report.ok && /version 4\.22\.0\b/.test(report.lean) &&
    complete(report.checked, claims) && complete(report.controls, controls) &&
    approved.claims === report.claims && report.claims === hash(join(folder, "claims.mjs")) &&
    approved.cases === report.cases && report.cases === hash(join(folder, "cases.mjs")) &&
    report.crossed?.lines.length === 6 && report.crossed.hash === hash(join(dir, "Crossed.lean")) &&
    report.crossed.logHash === hash(join(dir, "crossed.txt")) &&
    approved.history === report.history && report.history === hash(join(folder, "History.lean.in")) &&
    report.checked.every(e => e.target === e.id && exact(e, Object.keys(claims[e.id])) &&
      e.sourceHash === hash(join("04-bench", e.source))) &&
    report.controls.every(e => e.target === controls[e.id].target && exact(e, [e.id]) &&
      e.rejected === "reject_" + e.id && e.rejectionHash === hash(join(dir, e.target, e.id + ".lean")));
  return { name: "Request proof sources, theorem types and counterexamples", ok, checks: report.checked.length,
    cases: [...report.checked, ...report.controls].reduce((n, e) => n + e.cases, 0),
    disagreements: report.crossed?.lines.length, goals: report.checked.reduce((n, e) => n + e.proofs.length, 0), controls: report.controls.length };
}
