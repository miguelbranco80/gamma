# A shelf called Collected

16 December 2026

Give the [pickup starter](../compiler/starter/machine/main.gamma) a shelf named `Collected`. It reports that name after arrival. Ask to collect the parcel and read again. Same text. Now add a second version with a Boolean that marks completion. Version one is still ambiguous. The reader using version two can tell.

The [search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-ambiguity.mjs) revisits earlier inputs using differences between two public answers. The promising edit may be an arrival several steps before the last input. After the edit it starts again from scratch. Every reported pair must come from a single history in a fresh SQLite store, with the ordinary generated decisions, executable rules and complete view values. The stored terminal bit must change.

The parcel example needed a printer that could return `Printing label`. The example adapter never gives that response. The declared reply type allows it. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/view-ambiguity.test.mjs) independently submitted through the public API, printed once, closed the service and read the same value on the reopened ticket. A reply guard forbidding the matching value in a smaller example prevented a misleading report.

A caller might welcome a stable answer. Show the two reads and let the reader decide.
