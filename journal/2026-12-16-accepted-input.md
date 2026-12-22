# What follows from accepting the input?

16 December 2026

Two payout fields looked as if they required a common starting request identifier. In fact the [approval code](../04-bench/exp2-payout/approval.gamma) already says more. In the decision that accepts the approval, two identical caller payloads give the same expected label. The suffix contains the same caller, so we can remove it. Removing the fixed prefix leaves identical request identifiers.

[Lean](../04-bench/automatic/TextAssembly.lean) checked both removal equations without axioms. We used them as facts about typed joins in the [two-run check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/exchange-proof.mjs). The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/accepted-input.test.mjs) remove one equation at a time. Another control adds a second way to accept the same input. Each loses the implication. When both parts can vary a delimiter still leaves two possible readings.

Seventy-seven fields now follow from matching the selected exchange. Two require the service key. We launched two different orders with identical parcel or room queries and got distinct order keys in SQLite. Those assumptions are necessary.

The same accepted approval still permits different amounts. Trying to require the amount too highlighted another gap. We could see the additional equality in the formula, yet the automatic search could no longer produce a successful payment.
