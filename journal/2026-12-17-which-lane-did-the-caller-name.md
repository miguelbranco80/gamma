# Which lane did the caller name?

17 December 2026

In the [rail test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-refusal.test.mjs) the caller sends `west`. The sign expects `east-lane` after it appends `-lane`. We used to report the rejected transaction and leave the general question open. The new [guard comparison](../compiler/bin/model/guard-words.mjs) proves that every typed request from this branch fails. Repairing one letter sequence restores the committed decision. Changing equality to inequality on the caller side also removes the proof, even when the first attempted name still fails.

The trick was to preserve the numbering used for ordinary comparisons, then relate each successful append to its actual UTF-16 units. A reverse map lets us use equal spellings to recognize the same value. Different pieces can spell the same word. A comparison that treated the pieces as a unique decomposition would be wrong.

The [paired controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-request-lengths.test.mjs) include repeated inputs, different emoji of the same length, a shared prefix or suffix, distinct splits of the same literal and a skipped comparison. All 26 focused tests passed. Rechecking 48 original files kept all 26 caller and timer tables and found no new conflict. This is a gain on constructed cases. The amount of literal expansion is capped and the proposal search can still miss a refusal. No owner rule was added.
