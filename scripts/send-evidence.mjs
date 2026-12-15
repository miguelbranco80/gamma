// Independently reviewed request fields. The compiler cannot decide which
// rules matter, how many constructions were expected, or the intended fee.
import { isDeepStrictEqual } from "node:util";
const arg = name => ["arg", name];
const text = literal => ["lit", literal];
const money = { req: arg("req"), amount: arg("amount") };
const key = ["+", text("payout:"), arg("req")];
const cancel = kind => ({ req: arg("req"), checkId: ["+", arg("req"), text(":" + kind)] });
const fee = ["/", arg("gross"), ["int", 100]];
const order = ["record", {
  operation: arg("operation"), payee: arg("payee"), currency: arg("currency"),
  gross: arg("gross"), fee, net: ["-", arg("gross"), fee],
}];

// Values in the middle column count lowered constructions. A retry and an
// initial call can use the same expression on the same line in a task.
const expected = {
  PayoutFlow: {
    budget_order: ["Checks.run_budget", 1, money],
    compliance_order: ["Checks.run_compliance", 1, money],
    budget_target: ["Checks.cancel_budget", 4, cancel("budget")],
    compliance_target: ["Checks.cancel_compliance", 4, cancel("compliance")],
    authorized_payment: ["Bank.bank_payout", 2, { "token.req": arg("req"), amount: arg("amount"), key }],
    lookup_target: ["Bank.bank_lookup", 1, { key }],
  },
  PayoutV2: {
    approved_order: ["Approvals.check", 2, { order }],
    post_order: ["Bank.post", 1, { order }],
    lookup_order: ["Bank.lookup", 2, { order }],
    ledger_order: ["Ledger.record", 2, { "item.payment": order }],
  },
  Publish: { inspect_input: ["Objects.inspect", 2, { blob: arg("blob") }] },
  Dispatch: { original_parcel: ["Desk.issue", 1, { key: arg("operation"), parcel: arg("parcel") }] },
  Archive: {
    inspect_target: ["Vault.inspect", 2, { ticket: arg("id") }],
    lookup_target: ["Vault.lookup", 2, { ticket: arg("id"), digest: arg("sha256") }],
    destination: ["Vault.publish", 2, { ticket: arg("id"), body: arg("data"), digest: arg("sha256") }],
  },
  PrintJob: {
    correct_job: ["Spool.create", 1, { key: arg("operation"), content: arg("content") }],
    correct_lookup: ["Spool.inspect", 4, { key: arg("operation") }],
  },
  Reserve: {
    same_room: ["Calendar.check", 2, { room: arg("room") }],
    same_request: ["Calendar.claim", 1, {
      key: arg("operation"), room: arg("room"), slot: arg("slot"), customer: arg("customer"),
    }],
    same_slot: ["Calendar.lookup", 2, { room: arg("room"), slot: arg("slot") }],
  },
};

export function requireSends(name) {
  return Object.keys(expected[name] ?? {}).flatMap(rule => ["--require", "Send_" + rule]);
}

export function sendCoverage(name, report) {
  const selected = Object.entries(expected[name] ?? {});
  const rows = report?.sendAgreements ?? [];
  if (!Array.isArray(rows) || rows.length !== selected.length) return null;
  // Runtime predicates also appear in the legacy schema-1 list. A successful
  // bounded run must link precisely the rules we selected to source checks.
  if (!Array.isArray(report?.runtimeOnly) || !Array.isArray(report.runtimeChecks)) return null;
  const names = new Set(selected.map(([rule]) => rule));
  if (report.runtimeOnly.some(row => !row || typeof row.name !== "string") ||
      new Set(report.runtimeOnly.map(r => r.name)).size !== report.runtimeOnly.length ||
      !isDeepStrictEqual(report.runtimeChecks, report.runtimeOnly.map(row => ({
        ...row, sendCheck: names.has(row.name) ? "matched" : "not-requested",
      })))) return null;
  let sites = 0, comparisons = 0;
  for (const [rule, [target, count, fields]] of selected) {
    const row = rows.find(r => r?.name === "Send_" + rule);
    if (!row || row.target !== target || !Number.isSafeInteger(row.line) || row.line <= 0 ||
        !report.runtimeChecks.some(r =>
          r.name === rule && r.target === target && r.line === row.line) ||
        typeof report.replay !== "string" || !report.replay.includes("--require 'Send_" + rule + "'") ||
        !Array.isArray(row.sites) || row.sites.length !== count ||
        !row.sites.every(n => Number.isSafeInteger(n) && n > 0) ||
        !Array.isArray(row.equalities) || row.equalities.length !== Object.keys(fields).length) return null;
    for (const [field, equals] of Object.entries(fields)) {
      if (!row.equalities.some(e => e?.field === field && isDeepStrictEqual(e.equals, equals))) return null;
    }
    sites += count;
    comparisons += count * row.equalities.length;
  }
  return { sendRules: selected.length, sites, comparisons };
}
