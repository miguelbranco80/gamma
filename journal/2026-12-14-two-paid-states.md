# Two programs that both report Paid

The [previous first run](2026-12-14-what-to-try-first.md) put a parcel desk in reach of one command. It still made the reader infer what the language looked like from the middle of a task. The [new opening](../README.md) starts with a named state machine and a question the reader can answer before installing anything. The bank has posted a debit and the worker never saved the receipt. What should the next worker do?

I ran [two versions](../04-bench/exp2-payout/intro/README.md) against a local bank that accepts a repeated payment. Each first process exits after SQLite commits 4,200 cents. Each second process ends in `Paid`. Looking up the receipt leaves one debit. Sending the payment again leaves two.

Deleting the crash case produced `E0602`. Sending the payment again satisfied the compiler. Keeping the [policy](../04-bench/exp2-payout/intro/payout.policy) fixed, TLC reached the recovery witness for lookup and reported a second queued payment after `UncertainCrash` for retry. The model can see that choice. It cannot count the cents in the bank’s database.

The [tests](../scripts/starter.test.mjs) now check the printed source and both traces. Changing just the adapter to store one cent too much fails the ledger check before restart. A final-state assertion alone would have missed both mistakes. The [parcel tutorial](../FIRST_15_MINUTES.md) remains the place to edit a task.
