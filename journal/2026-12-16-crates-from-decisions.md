# What did the code say about how many crates to move?

16 December 2026

The stock reading disappears from the saved state before anyone scans the load. Could Gamma still show that every move leaves eight crates behind?

The [history calculation](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/limit-history.mjs) remembers the latest handled reading in the proof alone. It tries relationships between that reading and saved fields, then discards any it cannot justify across every step. [A second check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/request-limits.mjs) asks whether any send can violate the surviving bounds. Each script has a positive check too. For a multiple we need a possible nonzero request in the abstraction.

In [Crates](../04-bench/auto-holdout/supply/app.gamma), the issued quantity is between the order limits, a multiple of six, at most the reported free space and at most stock less eight. A real SQLite run issued twelve when stock was twenty, space twelve and the order exactly twelve. We got all five facts without adding a rule. They relate readings and the eventual request. A stale reading can still describe the wrong world.

The [same run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-much-can-we-send) found that a radio cue fits between five and eight seconds short of its window. On 22 stripped programs the extra information was much thinner. Only seven even sent numbers. Sixteen of the 17 facts repeated information already conveyed by payment equations. For those we keep the shorter, more precise statement in the report.
