# A refusal after a loss

18 December 2026

The [payment handler](../04-bench/exp2-payout/payout.gamma) can reject a first attempt. After losing an answer it should tell the caller that another refusal needs reconciliation. We kept checking the number of retries, whether the amounts agreed and which service saw the same key. None of those questions covers what the caller can read after the second answer.

The [new proof](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/loss-answer-proof.mjs) marks the point at which the machine handled a particular write's timeout or crash. It includes the resulting step and every further decision. In the marked states, reaching `Paying` again requires at least two attempts. A later successful terminal read cannot be `Rejected`. No one supplied that property to the checker.

Three changes lose the proof. Reset the counter, move the threshold, or change only the display for reconciliation. The last edit preserves all the request data and the internal destination. An open proof still needs a real execution to establish that the answer occurs.

Initially none of the sixteen photo-copy examples had a usable selector. The terminal state holds the public result as a variant. Its assignment already records whether each tag was selected. Checking these assignments added 32 exclusions. In the [historical run](../04-bench/auto-holdout/README.md#which-answers-can-a-write-loss-rule-out) Z3 confirmed 235 exclusions and left 563 questions open. The proof makes no claim that a loss is reachable, that the service committed anything, or that every payment should follow this rule.
