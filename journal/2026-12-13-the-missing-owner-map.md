# 13 December 2026 — The missing owner map

We put an ordinary generator and a handler with a named state behind the same interpreter. We expected the handler to make it easier to see which caller a receipt would settle. The [paired runs](../04-bench/handlers-and-replay.md) gave a more precise answer.

We could reconstruct the callers in every tested case from the ownership map, or from the full input and history with the original code. The set of outstanding calls alone always left ambiguity in the Writer example. Giving either program the map resolved it. We measured information available at an interruption. A reader study would still be needed to establish which form people find easier to reason about.

The recovery comparison surprised me more. Reversing independent submissions was harmless here, yet an ordered replay comparison blocked every tested upgrade. Exchanging callers could leave both storage commands identical and pass that comparison. Storing the old assignments directly protected those interrupted instances, while a private state rename stranded them until we added a compatible reader.

I still want an explicit account of the work a program owes when it stops. I would make that information inspectable under either style. The choice of which facts must survive an upgrade has stronger support from this experiment than a requirement to write every state by hand.
