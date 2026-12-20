# Two edits are enough to try the prototype

20 December 2026

The question today was where to stop. A long list of passes gives little feel for which part of the program the verifier understands. I wanted one command that would exercise a proof, an actual execution and a rejected change with no hand editing.

Run `npm run --silent demo:core`. The [demo](../04-bench/automatic/core-demo.mjs) holds the [Payout policy](../04-bench/exp2-payout/payout.policy) and the [calling task](../04-bench/exp4-payments/payout-v2.gamma) fixed. It uses the ordinary public core command on each original and on a temporary edit. Counts come from the observed decision that answered the question. One run can witness a fifth request and then go on to violate the ceiling.

Locally the reset reached six at decision 19. Dropping the posting comparison left Writer's subject proof intact. The caller stopped the wrong answer before publication. Those failures have different consequences. An external audit is still needed to establish actual debits or a ledger entry.

The longer CI runs retain the TLC and Lean work. A [CLI test](../04-bench/automatic/core-cli.test.mjs) had given the entire composition the same timeout as one solver call. I increased only the outer test timeout. The individual solver budgets and assertions stayed in place.
