# A correct rule on missing rows

I shortened the dispatched query to the first row. The abstract proof still passed. Its input was a list of rows and the predicate was the same. The query could quietly omit precisely the row that needed recovery.

I built a second test with [448 SQLite fixtures](../04-bench/exp7-pi/driver/model/README.md#can-the-query-give-lean-the-wrong-rows). It reads all rows in a separate query and records held calls from the adapters. Both stores saw the same fixtures. Yet the shortened query changed 68 answers. A live first call could hide an expired second lease. In another case the worker wanted to return in 80 milliseconds when a second claim needed attention in three.

[Lean proved](../04-bench/exp7-pi/driver/model/Observations.lean.in) that the rule determines a unique answer at this level of observation. The kernel then checked each original answer against the full fixture. The changed store satisfied the rule precisely on the cases where it agreed. Substituting a single incorrect answer into the original observations made the certificate fail. Two Node versions produced identical input files.

The image of a verified scheduler is tempting. The actual result is narrower and useful. The general proof covers an arbitrary list of rows. The finite proof checks the captured answers despite errors the translator might miss. Both still depend on how we turn a live system into data, and neither can deliver a missed callback.
