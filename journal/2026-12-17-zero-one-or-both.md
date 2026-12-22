# Can both cancellations be absent?

17 December 2026

A payout waiting for two checks can receive one answer first. Cancelling after that answer should cancel only the remaining check. A timeout cancels the same outstanding checks but stores a different destination. The state transition alone cannot tell us which calls remain.

We [checked every subset](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-cancellations-are-queued-together), binding the ordered sites, the two IDs, deadlines and saved result to the same decision. There was an extra case. The declared state permits neither check to be present. An independent induction through every entry to `Checking` ruled that case out from a fresh start. We still show it as typed. A different program in the tests needs exactly that case.

SQLite committed all three remaining combinations for the caller and the alarm, plus six trials with deferred input. Another fixture let each request pass separately while refusing the pair. An overflow on the second cutoff rolled back both the first request and the event receipt. Editing just the second timeout in storage invalidated the report.

That makes 112 of the 115 handlers in the audit. This proof concerns work queued by a committed decision. Delivery order, progress and migrations remain separate questions.
