# The payout passed the model and still could not cancel

17 December 2026

I changed one argument on line 215 of [the payout](../04-bench/exp2-payout/payout.gamma). Pass `req` for both arguments to the compliance cancellation. The request type still matched. The bounded model still reported that the declared checks passed. On the same file, [the new review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-cancellation-is-blocked) stopped with exit 1.

The budget and compliance calls are conditional. If both checks are still outstanding, the job ID sent to compliance cannot equal the payout ID with `":compliance"` appended, as the existing guard demands. This follows from the implementation and its executable rules. We wrote no new owner specification.

[The SQLite control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-requests.test.mjs) defers an approval, tries to cancel and checks the rollback. After a passing compliance result, the identical cancellation ID works. Now it needs only the budget cancellation. The reported contradiction is about requests active together. Saying cancellation is impossible would be wrong.

A separate experiment exposed a gap in treating every service's string lengths independently. Two services can constrain one value using different literal dictionaries. We now use the same [length for the same translated atom](../compiler/bin/model/guard-terms.mjs) and require additivity only for successful appends. [New controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-request-lengths.test.mjs) include different send orders, Unicode, a cycle of strict length increases and a successful call with an empty suffix. Equally long strings still need a different argument to distinguish them.
