# Which call could actually move the program?

17 December 2026

Knowing that `Held` has a caller handler leaves a librarian guessing
which name to use. In the [library](../04-bench/exp6-first-use/library/main.gamma),
issuing the book to the saved patron works. It moves the book to
`Issued`. Returning the book can start the cycle over.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/caller-strategy.mjs) tries constants
and fields a caller could supply. For every possible idle state in the
fresh work proof, it asks whether some such call has a fixed effect
for every valid checkpoint under stated clock conditions. It checks for
a trap, refusal or different result, then exercises the proposed input
on a fresh SQLite history. A caller needs the named values and enough
time and capacity. Chained calls must share a usable instant. A failure
to find an action leaves the question open.

The [audit](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-strategy-audit.mjs) repeated 112
solver answers. Of 21 programs with caller waits, 19 have a checked
action at each of their 31 possible idle tags. Twelve allow terminal
paths from all those tags. These can include rejection and withdrawal.
Six can start work. The library actions only move the book between tags.
The depot recount has several possible destinations. The museum sends
notifications outside this check.

We kept [the distinction](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-call-would-actually-work)
in the report. Offering an available call says nothing about whether
that call is appropriate or whether anyone will make it.
