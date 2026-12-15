import assert from "node:assert/strict";

// Inject only a positive integer from the checked command. The recipient's
// minimum is an independent premise in the reviewed theorem. Pin its wording
// here so changing the promise requires reviewing its formalization.
export function retention(template, report) {
  assert(report.schema === 1 && report.status === "bounded" && report.inputCoverage?.states > 0 &&
    report.file === "04-bench/exp2-payout/payout.gamma" &&
    report.policy === "04-bench/exp2-payout/payout.policy", "need the PayoutFlow owner report");
  const matches = report.assumptions.filter(a => a.name === "A4_bank_retention");
  assert(matches.length === 1 && matches[0].text ===
    "Bank retains idempotency keys >= 7d; safe_until = now + 6d stays strictly inside retention.",
    "review the recipient assumption");
  const [entry] = report.requestWindows;
  assert(report.requestWindows.length === 1 && entry.operation === "Bank.bank_payout" &&
    entry.status === "bounded" && entry.firstLines.length > 0 && entry.retryLines.length > 0 &&
    Number.isSafeInteger(entry.durationMs) && entry.durationMs > 0, "need the verified payment deadline");
  return template.replace("@@WINDOW@@", String(entry.durationMs));
}
