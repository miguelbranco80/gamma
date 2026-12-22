# What exactly stayed the same?

16 December 2026

Take [Transfer](../04-bench/exp2-payout/tests/fixtures/transfer.gamma). The code asks for approval by ID. It computes a fee locally and sends the proof and amount to the bank. Can I keep the approval exchange identical and change the amount? Yes. On two fresh starts the same ID and proof preceded payments of 99 cents and 1 cent. No one wrote a requirement for cents.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/authority-pairs.mjs) finds copied values, holds the answer and any selected request constant, and varies one starting input. Both traces have to pass the executable guards. We rebuild and replay the decisions. Separate [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/authority-pairs.test.mjs) inspect actual claims from two SQLite databases.

This is a question for the reader. If approval is an operation on a previously registered order, the bank might reject one of the amounts. We supplied hypothetical replies.

The larger payout also accepts an identical caller input for two amounts. But the earlier requests to both checking services differ. Hiding them would make the evidence misleading. A deterministic substitution can also evade this search. Keep the field comparisons and the two-release check.
