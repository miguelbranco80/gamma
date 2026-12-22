# What did the program already decide at startup?

17 December 2026

A reader could reconstruct which consent publishes a clip but could not establish whether the gallery started empty. The old start analysis looked for a choice. The answer here is one unconditional transition.

The [initial state check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-is-visible-when-creation-commits) now works on direct starts. It uses all fields from the creation call, including those that are unavailable later. A separate [composition](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/start-read.mjs) substitutes the proved assignments into a public read formula. For the gallery that yields Choosing, no queued work and an empty link. For Payout the same analysis shows Checking with two requests.

I ran `node 04-bench/automatic/start-direct-audit.mjs --graph` on 51 programs using the [documented command](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-is-visible-when-creation-commits). All four branching starts and 45 direct starts had proofs. All 45 direct examples agreed with the projected TLC graph. All 35 direct public views had initial formulas. The other two starts need a real caller queue assigned to a Writer. Inventing the head and tail would miss the point of checking the protocol.

The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/start-direct.test.mjs) include a rejected creation, changes to stored fields and a wrong deadline. Even a complete initial read says nothing about whether the host creates exactly one instance per tape.
