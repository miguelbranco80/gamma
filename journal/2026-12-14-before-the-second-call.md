# Before the second call

A checker that notices two debits on reply still leaves two debits. We ran the [generated payment client](../04-bench/exp2-payout/intro/guarded.mjs) with an independent order and a bank that accepts every insert. The bank commits and the process exits inside the adapter. A second process opens the same databases.

[The guard](../runtime/src/outcome.ts) now checks the recipient statement before allowing an append. It refuses to repeat the write when a row already exists or the statement is incomplete. One wrapper also refuses overlapping writes for the same operation. An explicitly idempotent recipient can see the same request again, but its receipt must remain stable.

[The process test](../04-bench/outcomes.test.mjs) used different identifiers for the worker, the authorization and the invoice. A changed payment ID produced zero calls. With a blind retry, the bank still had one row and the replacement worker made zero calls. In both cases the job remained unconfirmed. With a normal lookup it recovered successfully. Altering the amount by a cent or inserting a second row between launches stopped the positive lookup from reaching `Paid`. The offline audit reported both ledger changes as violations.

This preflight has a real limit. Another worker can race an empty read. An old request can arrive after it. Enforce uniqueness in the recipient's transaction for that case. The [first-run demo](../04-bench/exp2-payout/intro/README.md#stop-a-bad-request-before-it-reaches-the-bank) now shows both the unguarded mistake and the guard's refusal.
