# Follow a record into the decision

16 December 2026

The first version of the induction proof understood scalar helpers. One important omission was easy to miss. In [Payout](../04-bench/exp4-payments/payout-v2.gamma) the bank receives an order. A single function builds that order. Forgetting the return value loses the operation, payee, gross, fee and net in one go.

I taught the [source analysis](../compiler/src/refine/scalar/induction.rs) to follow a local function into a fresh scope. It evaluates each argument in its original scope and keeps track of shadowing, nested copies and record updates. A conditional can keep a field if both alternatives supply it. The representation records types alongside outgoing terms. Otherwise an integer zero could look just like the first string in the table of known strings.

The [independent example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction.test.mjs) weighs two loads. The labels differ but each load gets the same weight. Replacing a field with the old weight, or adding one on just one branch, loses the proof and changes the generated result. I ran both branches of all three versions. The 22 program comparison still agreed on 299,657 facts.

Following the order tells us what the code did. That leaves a useful question for a reviewer. Which of those values reaches the bank on every path?
