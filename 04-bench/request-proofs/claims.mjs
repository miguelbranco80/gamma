// Independent Lean types. Review this file and History.lean.in separately
// from the compiler, application predicates and proof tactics.
const check = "∀ (req : String) (amount : Int) (owner : String) (sent : Int), " +
  "permits req amount owner sent ↔ owner = req ∧ sent = amount";
const cancel = suffix => "∀ (req : String) (amount : Int) (owner job : String), " +
  'permits req amount owner job ↔ owner = req ∧ job = req ++ ":' + suffix + '"';
const queued = "∀ (batch : String) (sent head : R_Change), permits batch sent head ↔ sent = head";

export const claims = {
  "Checks.run_budget": { budget: check },
  "Checks.run_compliance": { compliance: check },
  "Checks.cancel_budget": { cancel_budget: cancel("budget") },
  "Checks.cancel_compliance": { cancel_compliance: cancel("compliance") },
  "Bank.bank_payout": {
    authorized_order: "∀ (req : String) (amount : Int) (token : R_ApprovalToken) (sent : Int) (key : String), " +
      'permits req amount token sent key ↔ (token.f_req = req ∧ sent = amount) ∧ key = "payout:" ++ req',
    same_approval: "∀ (token : R_ApprovalToken), " +
      'permits token.f_req 100 token 100 ("payout:" ++ token.f_req) ∧ ' +
      'permits token.f_req 200 token 200 ("payout:" ++ token.f_req)',
  },
  "Bank.bank_lookup": {
    lookup: '∀ (req : String) (amount : Int) (key : String), permits req amount key ↔ key = "payout:" ++ req',
  },
  "Objects.inspect": {
    inspect_input: "∀ (id channel base blob requested : String), permits id channel base blob requested ↔ requested = blob",
  },
  "Catalog.publish": {
    original_edit: "∀ (id channel base blob : String) (sent : R_Change), permits id channel base blob sent ↔ " +
      "sent = { f_operation := id, f_channel := channel, f_base := base, f_blob := blob }",
  },
  "Repository.current": { read_queued: queued },
  "Repository.find": { find_queued: queued },
  "Repository.apply": {
    decision: "∀ (batch : String) (sent : R_Change) (observed : String) (ok : Bool) (head : R_Change), " +
      "permits batch sent observed ok head ↔ sent = head ∧ ok = decide (head.f_base = observed)",
    unique_bases: "∀ (tip : String) (used : List String), History true true tip used → (tip :: used).Nodup",
    stale_update: 'History false true "r2" ["root", "root"]',
    reused_revision: 'History true false "r3" ["root", "r1", "root"]',
  },
};

export const controls = {
  sibling_job: {
    target: "Checks.cancel_compliance",
    before: 'job == req + ":compliance"',
    after: '(job == req + ":compliance" || job == req + ":budget")',
    admits: 'permits "x" 100 "x" "x:budget"',
  },
  moved_channel: {
    target: "Repository.apply",
    before: "write_queued on Repository.apply(edit, observed, accept) from Catalog.publish(first) => edit == first",
    after: "write_queued on Repository.apply(edit, observed, accept) from Catalog.publish(first) => edit.operation == first.operation",
    admits: 'permits "b" ⟨"op", "other", "-", "file"⟩ "-" true ⟨"op", "guide", "-", "file"⟩',
  },
  stale_base: {
    target: "Repository.apply",
    before: "accept == (edit.base == observed)",
    after: "accept == (edit.base == edit.base)",
    admits: 'permits "b" ⟨"op", "guide", "old", "file"⟩ "new" true ⟨"op", "guide", "old", "file"⟩',
  },
};
