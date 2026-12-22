# Can I see the next item without reading the same fields three times?

17 December 2026

Reading the [ledger Writer](../04-bench/exp4-payments/writer.gamma) took less time than reading the checked explanation. The program used one arm for three replies. The report listed every assignment three times. The question I wanted to answer was which item gets a receipt and which one goes to the next watch.

The [formatter](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-rule-text.mjs) now groups three or more adjacent alternatives when their entire checked effect agrees, including the source location, operation, clocks, scope and handoff order. An emission or buffered example rules out grouping. The incoming events still have different histories. A [field list](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-rule-text.mjs) names consecutive same-name copies, stopping at a rename, different expression or different source. This makes the switch from `saved.head` to `saved.tail.value` easier to find.

I rendered the same five saved reports from `81b55de` before and after. The Writer went from 110 to 60 lines and the indexer from 84 to 57. The other three lengths stayed the same. [The tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-peer.test.mjs) split the timeout arm into a separate four-second watch. SQLite confirmed the change. A separate rendering control puts the net value into the fee field. It has to stand out on its own. Shorter text alone does not measure comprehension.
