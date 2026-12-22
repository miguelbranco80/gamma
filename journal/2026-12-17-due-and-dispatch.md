# Can the wrong millisecond strand a timer?

17 December 2026

I tried to keep a failed argument out of the worker guard analysis. That test unexpectedly got no refusal at all. It was missing the successful example needed to compare a failure against. A timer was due at 3,000 ms. Its first request rejected exactly 3,000 ms.

Two parts of the [search](../compiler/bin/model/source-prefix.mjs) agreed too closely. The path formula equated delivery with the deadline, and [materializing an input](../compiler/bin/model/source-inputs.mjs) ignored the suggested time anyway. Both assumptions excluded a real late worker. I kept the on-time preference, allowed later deliveries for grouped request searches and left the due time inside the event untouched.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-multiple-payload.test.mjs) include an argument that fails only at 7,531 ms, then invert the predicate to admit only that instant. Separate runners at 7,530 and 7,532 handed off both requests. At 7,531 both stayed out of the queue and the original timer remained active. Making 3,000 the only forbidden instant gave a small positive example at 3,001.

Another variant rejects only at 2,999. The solver can find a bad decision in isolation. No legal worker reproduces it from this start. The general argument check remains open. This change improves the search. It still takes a separate proof to rule out failure or show that waiting longer cannot help.
