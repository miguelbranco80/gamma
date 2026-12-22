# The right exit with the wrong price

18 December 2026

Two presses offered the same job. Hill charged 590 and Pier charged 600. We let [Dispatch](../04-bench/auto-holdout/dispatch/dispatch.gamma) collect the quotes in SQLite, captured the state and gave exactly that state to the solver. Both chose Hill. Reversing just the solver's price comparison kept every branch comparison green. The model now saved 600 and would book at 600. Both choices led to `Booking`.

We now check [the assignment itself](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-the-right-exit-carry-the-wrong-quote). The price, ticket, shop and times must each agree with the expression in the source. Named arguments, a local variable reused after a send and a borrowed cancellation handle all matter. This caught an older deliberate argument swap even with the first compiler check disabled.

We nearly gave ourselves credit for the tag in `Some(1 / (v - v))`. The generated program cannot store that tag. The division fails first. The same holds if another field or an earlier send fails, or a destination requires a positive number and gets zero. We check the surrounding expressions before counting an active value.

Across six programs, changing each of 925 checked fields individually always failed. These are questions about the translation. The state may be unreachable and a text comparison may still be using an abstract concatenation. No amount of agreement could tell us whether a customer wanted the cheaper shop or the earlier pickup.
