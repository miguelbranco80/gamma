# Where could the last handler leave us?

16 December 2026

Finishing all the work and sitting forever in a state with no next event both give a finite sequence of committed handlers. To tell them apart we needed an additional source property.

The [parallel driver](../04-bench/exp7-pi/driver/parallel.gamma) shows the difference. The slow reply can leave the instance waiting for the fast one. Replace `stay` with `enter` and the state still reads Waiting. In SQLite the pending fast request disappears. A live request counts toward the new proof only when every legal reply has a handler there. For payout, the two optional handles tell us which cancellations are actually live.

The [independent check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/live-work-corpus.mjs) considered 687 possible sets of delivery conditions and checked the proof against 49,956 sampled nonterminal frames. Combining it with [handler counts](2026-12-16-what-writer-must-miss.md) gives ten conditional termination results, six possible stops at named caller waits and six programs where handled work can still repeat. The deadline example needs delivery of either the timer or the reply.

A delivery condition includes a successful commit. A valid reply that triggers an arithmetic failure can leave the original attempt pending. On payout, continually processing timeouts can satisfy the delivery condition without satisfying the separate requirement for Drained. Reaching a terminal state also permits failure.
