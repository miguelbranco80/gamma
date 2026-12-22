# The last unexplained field was already being checked

17 December 2026

The [print desk](../04-bench/auto-holdout/dispatch/dispatch.gamma) selects a quote from two optional records. We could prove the machine stored and transmitted one common offer. We could separately prove which date would limit dispatch. The event table still said the booking cutoff was unknown.

Expanding the nested expressions that pick the winner again would give the reader a complicated formula. The useful statement is simply `safe_until = min(sent.quote.expires, sent.quote.ready)`. I factored out [the existing date check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/date-equation.mjs) and asked the branch checker to prove this equation on the very same path that established the selection. Replay reads both fields back from the queued payload.

[Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-options.test.mjs) move the deadline before both dates, remove one date, flip the comparison and change the cutoff stored in SQLite. A bound alone would have missed the first edit. The program can also deliberately use the later date or one fixed field. Gamma reports the difference and leaves the preferred date to the owner.

[The audits](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-exactly-triggers-the-camera) now report zero unknown fields in the branching starts, caller decisions and alarms of these 48 programs. That is a stopping point for this measurement. It excludes service replies, single-exit handlers, later delivery, and programs or fields outside the supported fragment. An explanation can still be too hard to read, or faithfully describe the wrong behavior.
