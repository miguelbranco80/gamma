// Independent acceptance criteria for which owner file and external events
// must be visible. Avoid pinning an internal checkpoint or a private path.
import { isDeepStrictEqual } from "node:util";

const payment = {
  file: "04-bench/exp4-payments/payout.policy",
  hash: "1d9b7feca1a1ce296181de444c8cc793892c498e9d01f9f89a682cf692fdfbca",
  required: ["Inv_authorized_post", "Inv_posting_before_record"],
  paths: {
    Reach_direct: ["Approvals.check::Granted", "Bank.post::Posted", "Ledger.record::Recorded"],
    Reach_recovered: ["Approvals.check::Granted", "Bank.lookup::Found", "Ledger.record::Recorded"],
  },
};
export const policies = {
  PayoutFlow: {
    file: "04-bench/exp2-payout/payout.policy",
    hash: "d6192c3a35f8a3448996bcdba7ed0b6079ba8c9e7a0f2053c1d437e8e28a737d",
    required: ["Inv_payment_needs_both_checks"],
    paths: { Reach_can_issue_payment: ["Checks.run_budget::Pass", "Checks.run_compliance::Pass", "Approve"] },
  },
  Payout: payment,
  PayoutV2: payment,
  Publish: {
    file: "04-bench/exp5-publish/publish.policy",
    hash: "61abc5f340cd1473a5a892e02b4d4c6517015a4320889829f8d6e3daaf592b87",
    required: ["Inv_present_before_decision", "Inv_no_missing_file_decision"],
    paths: {
      Reach_complete: ["Objects.inspect::Present", "Catalog.publish::Decided"],
      Reach_missing: ["Objects.inspect::Absent"],
    },
  },
};

export function policyCoverage(policy, report, archivedHash) {
  const names = entries => entries.filter(c => c.file === policy.file).map(c => c.name).sort();
  if (archivedHash !== policy.hash || report.policy !== policy.file || report.status !== "bounded" ||
      !isDeepStrictEqual(names(report.claims), [...policy.required].sort()) ||
      !isDeepStrictEqual(names(report.witnesses), Object.keys(policy.paths).sort())) return false;
  return report.witnesses.every(w => {
    const events = w.trace.map(s => s.event);
    if (w.status !== "reached" || events[0] !== "init" || !w.line) return false;
    if (w.file !== policy.file) return w.file === report.file;
    return policy.paths[w.name].every(e => events.includes(e));
  });
}
