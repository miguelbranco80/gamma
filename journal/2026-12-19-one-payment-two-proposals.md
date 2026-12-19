# One payment, two proposals

19 December 2026

I changed the key in Payout's retry. The existing test showed that the guard vetoed it, SQLite still had just one payment and the first key differed from the second proposal. Then I asked for `issue/Bank.bank_payout/repeat` by itself. The release gate said it was met.

The [issue observer](../compiler/bin/core/observe.mjs) put committed commands and the final refused proposal in a single list. Recording the word “proposal” on the result was too late. The search had already accepted it as an example of two issues.

The observer now chooses the boundary before interpreting the list. For existence, take the issued portions of the durable command sequence and retain two distinct attempt IDs. For a universal comparison, include a proposed value even if that value itself caused a veto. A single decision can contain two genuine issues. In Writer the same check runs after grouping by the assigned queue head.

[The Payout test](../04-bench/automatic/core-payout.test.mjs) now requires the original program to demonstrate a repeat. On the edited program that obligation remains unverified, while both the changed key and the veto remain visible. The [CI profile](../scripts/core-checks.mjs) now asks for the repetition, key, amount and authorization rule alongside its independent ceiling and fifth-payment witness.
