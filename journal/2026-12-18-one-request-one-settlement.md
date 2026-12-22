# One request can settle only once

18 December 2026

The [lamp](../04-bench/automatic/lantern.gamma) can ignore a lost reply without changing any saved field. The proof used to let the very same request answer again. That could hide a useful conclusion. With just one request and no replacement, the success handler can never run after that loss.

Count pending and dispatched requests together. A reply spends one, including a silently settled loss. On a stay keep the siblings. On entry remove all old requests. Add the new sends on the selected path. The counter deliberately overestimates live requests if a stay explicitly cancels some. This lets the proof cover more histories than SQLite can produce.

The interesting case involved four requests. A bound on remaining replies alone was insufficient because confirmations could arrive before the loss. Combining the number saved with the number still available gives the bound of three. Four confirmations become impossible. Three are still attainable. Issuing a replacement can make four possible again.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/lantern.test.mjs) exercised forty fresh SQLite histories over ten variants, including re-entry and stale completions. All 23 lamp and answer tests passed. The earlier 191-program audit returned exactly the same results. These examples exercise a gap that the historical collection did not measure.
