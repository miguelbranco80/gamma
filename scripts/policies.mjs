// Independent acceptance criteria for which owner file and external events
// must be visible. Avoid pinning an internal checkpoint or a private path.
import { isDeepStrictEqual } from "node:util";

const payment = {
  file: "04-bench/exp4-payments/payout.policy",
  hash: "42ddeb210c6a982b757b43284f214e858fd889ce029d8a94c2afdd9e9c4a6481",
  required: ["Inv_authorized_post", "Inv_posting_before_record", "Inv_ordered_answer",
    "Inv_honest_answer", "Inv_denied_answer", "Inv_cancelled_answer", "Inv_versions_while_recording"],
  paths: {
    Reach_direct: ["Approvals.check::Granted", "Bank.post::Posted", "Ledger.record::Recorded"],
    Reach_recovered: ["Approvals.check::Granted", "Bank.lookup::Found", "Ledger.record::Recorded"],
  },
};
export const policies = {
  PayoutFlow: {
    file: "04-bench/exp2-payout/payout.policy",
    windows: { "Bank.bank_payout": 6 * 86_400_000 },
    timers: { CheckTimedOut: 30_000, ApprovalExpired: 86_400_000, RetryNow: 5_000 },
    hash: "4674779dc5864c0b558c8ac4870bdc999995a391e6fae9c373428eb67b44f4c6",
    required: ["Inv_payment_needs_both_checks", "Inv_lookup_after_timeout", "Inv_lookup_after_crash", "Inv_payment_limit",
      "Inv_prior_result_open", "Inv_paid_with_evidence", "Inv_honor_receipt"],
    paths: {
      Reach_can_issue_payment: ["Checks.run_budget::Pass", "Checks.run_compliance::Pass", "Approve"],
      Reach_first_failure: ["Approve", "Bank.bank_payout::Fatal"],
      Reach_retry_disputed: ["Approve", ["Bank.bank_payout::TimedOut", "Bank.bank_payout::UncertainCrash"],
        ["Bank.bank_lookup::NotFound", "Bank.bank_lookup::TimedOut"], "RetryNow", "Bank.bank_payout::Fatal"],
      Reach_fifth_payment_request: ["Approve", "RetryNow", "RetryNow", "RetryNow", "RetryNow"],
      Reach_retry_after_crash: ["Bank.bank_payout::UncertainCrash",
        ["Bank.bank_lookup::NotFound", "Bank.bank_lookup::TimedOut"], "RetryNow"],
    },
  },
  Payout: payment,
  PayoutV2: payment,
  Indexer: {
    file: "04-bench/exp5-publish/indexer.policy",
    hash: "027080cd6cdc77aaf852d9341495e177900b26c53e84bafc25b4748fad2c3760",
    required: ["Inv_refresh_after_move", "Inv_refresh_after_missing", "Inv_refresh_for_next_edit"],
    paths: {
      Reach_new_proposal: ["Repository.current::Head", "Repository.apply::Moved", "Repository.current::Head"],
      Reach_second_edit: ["Repository.current::Head", "Repository.find::Known", "Repository.current::Head"],
    },
  },
  Publish: {
    file: "04-bench/exp5-publish/publish.policy",
    hash: "f72764f59d62bfd0b46178641dc772a45fafab57b7c227817542c2c9616b609f",
    required: ["Inv_present_before_decision", "Inv_no_missing_file_decision", "Inv_still_pending",
      "Inv_missing_answer", "Inv_cancelled_answer", "Inv_publication_won", "Inv_publication_lost",
      "Inv_evidence_for_success", "Inv_evidence_for_conflict"],
    paths: {
      Reach_new_revision: ["Objects.inspect::Present", "Catalog.publish::Decided"],
      Reach_retained_revision: ["Objects.inspect::Present", "Catalog.publish::Decided"],
      Reach_cancelled: ["Cancel"],
      Reach_complete: ["Objects.inspect::Present", "Catalog.publish::Decided"],
      Reach_missing: ["Objects.inspect::Absent"],
    },
  },
};

export function windowOptions(policy) {
  return Object.entries(policy.windows ?? {}).flatMap(([op, ms]) => ["--fixed-window", op + "=" + ms + "ms"]);
}

function timeCoverage(policy, report) {
  const lines = values => Array.isArray(values) && values.length > 0 &&
    values.every(n => Number.isSafeInteger(n) && n > 0) && new Set(values).size === values.length;
  for (const [op, ms] of Object.entries(policy.windows ?? {})) {
    const windows = report.requestWindows;
    if (!Array.isArray(windows) || windows.length !== Object.keys(policy.windows).length) return false;
    const w = windows.find(row => row?.operation === op);
    if (!w || w.status !== "bounded" || w.durationMs !== ms || !lines(w.firstLines) || !lines(w.retryLines) ||
        typeof report.replay !== "string" || !report.replay.includes("--fixed-window " + op + "=" + ms + "ms") ||
        !Array.isArray(report.projection?.expiry?.linked) || !report.projection.expiry.linked.includes(op) ||
        report.projection.expiry.renewable !== false) return false;
  }
  for (const [event, ms] of Object.entries(policy.timers ?? {})) {
    const timers = report.projection?.timerDeclarations;
    if (!Array.isArray(timers)) return false;
    const matching = timers.filter(t => t?.event === event);
    if (!matching.length || !matching.every(t => t.afterMs === ms && Number.isSafeInteger(t.line) && t.line > 0)) return false;
  }
  return true;
}

export function policyCoverage(policy, report, archivedHash) {
  const names = entries => entries.filter(c => c.file === policy.file).map(c => c.name).sort();
  if (archivedHash !== policy.hash || report.policy !== policy.file || report.status !== "bounded" || !timeCoverage(policy, report) ||
      !isDeepStrictEqual(names(report.claims), [...policy.required].sort()) ||
      !isDeepStrictEqual(names(report.witnesses), Object.keys(policy.paths).sort())) return false;
  return report.witnesses.every(w => {
    const events = w.trace.filter(s => !/^(Defer_|ReplayIgnore_)/.test(s.action)).map(s => s.event);
    if (w.status !== "reached" || events[0] !== "init" || !w.line) return false;
    if (w.file !== policy.file) return w.file === report.file;
    // Budget and compliance may finish in either order. All the other
    // requirements are ordered subsequences. A nested array means either reply.
    const path = policy.paths[w.name];
    if (w.name === "Reach_new_revision" || w.name === "Reach_retained_revision") {
      const won = w.name === "Reach_new_revision";
      const status = won ? "Published" : "Conflict";
      const event = "Catalog.publish::Decided";
      const final = w.trace.at(-1);
      const entry = report.projection?.views?.["v1.status"]?.[final.state];
      const projected = final.viewVariant === undefined ? entry : entry?.[final.viewVariant];
      if (report.projection?.replyFlags?.[event] !== "accepted" || final.event !== event ||
          !isDeepStrictEqual(final.replyFlag, { field: "accepted", value: won }) ||
          !isDeepStrictEqual(final.seenFlags, [event + ".accepted=" + won]) ||
          final.views?.["v1.status"] !== status || projected !== status) return false;
    }
    if (w.name === "Reach_first_failure" || w.name === "Reach_retry_disputed") {
      const first = w.name === "Reach_first_failure";
      const final = w.trace.at(-1);
      const label = first ? "Rejected" : "NeedsReconciliation";
      const requests = final.sent?.["Bank.bank_payout"];
      if (final.event !== "Bank.bank_payout::Fatal" || final.views?.v1 !== label ||
          report.projection?.views?.v1?.[final.state] !== label ||
          !Number.isSafeInteger(requests) || (first ? requests !== 1 : requests < 2 || requests > 5)) return false;
    }
    if (w.name === "Reach_fifth_payment_request") {
      const op = "Bank.bank_payout";
      if (report.projection?.sent?.[op]?.saturatesAt !== 6) return false;
      let issued = 0;
      for (const step of w.trace) {
        const next = step.sent?.[op];
        if (next === issued) continue;
        if (next !== issued + 1 || step.event !== path[issued] ||
            /^(Defer_|ReplayIgnore_)/.test(step.action)) return false;
        issued = next;
      }
      return issued === 5;
    }
    if (w.name === "Reach_can_issue_payment") {
      const last = events.lastIndexOf(path[2]);
      return last > 0 && path.slice(0, 2).every(e => events.slice(0, last).includes(e));
    }
    let index = 0;
    for (const event of events) {
      const wanted = path[index];
      if (Array.isArray(wanted) ? wanted.includes(event) : wanted === event) index++;
    }
    return index === path.length;
  });
}
