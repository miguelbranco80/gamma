# Can a reply arrive on time and still not count?

17 December 2026

The old short report for the restart example said that every nonterminal step left work with a handler. That described both versions. As a caller, I wanted to know which answer could still finish the job.

With `stay Waiting`, three submissions left the first request active. Its `Ok` finished the run. With a send and `enter Waiting`, three earlier replies arrived before their timeouts and changed nothing. The fourth request finished. Each successful `Restart` in this version takes a route that re-enters the state and queues a fresh read. The [checker](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/restart-reads.mjs) reads that condition from the compiler separately from the SQLite replay. A branch that keeps the request in other circumstances removes the general conclusion.

The [print desk](../04-bench/auto-holdout/dispatch/dispatch.gamma) showed why counting attempts by operation is insufficient. A revision replaced both quotes. Raising the budget left them live. The [control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/restart-reads.test.mjs) with a separate adapter held several replies and returned the second before the first. A store that bumped only the revision on a stale answer caused a disagreement.

No owner rule was supplied. Whether restarting is useful, or should be forbidden, depends on what the caller meant.
