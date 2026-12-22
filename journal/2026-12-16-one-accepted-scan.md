# One accepted scan

16 December 2026

The [depot trial](2026-12-16-empty-crates.md) gave us a useful failed experiment. The model knew about a completed transfer. The ordinary execution check reached only Stopped. Another part of the same report showed an actual scan for six crates followed by a receipt. The answer check and the model check had separate searches.

We passed [the earlier inputs](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) to the model comparison. The earlier run had already executed the guarded program with SQLite. We still start the comparison from the beginning, with no hand-me-down state or assumption about which graph edge it will take. A fresh budget of up to 216 inputs leaves the existing search intact.

In [one control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-paths.test.mjs) the wrong model stops on a good receipt. Previously the executions we checked fit that graph. The new comparison reproduces a missing step. Reaching the handoff also lets us test a cancellation, an abandoned move and a lookup that accepts the wrong receipt in a single file.

[Across 99 programs](../04-bench/auto-holdout/supply/README.md#an-accepted-scan), only the depot programs gained new endings. Extra histories can exercise the same paths again. Counts of sampled decisions alone would exaggerate the gain.
