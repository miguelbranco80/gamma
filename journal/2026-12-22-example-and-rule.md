# A concrete example and a rule answer different questions

A rule such as “keep the authorized amount” has to survive arbitrary inputs. A scenario can instead say “after 4,999 milliseconds there should still be only one request.” The latter caught a one-line change from five to four seconds even though the changed timer was legal. The [new examples](../04-bench/exp19-rebuild/README.md) use both kinds of evidence.

A test suspends the adapter at the handoff. When it supplies an answer, the normal runner still owns the route, generation and transaction. That made it possible to test abandoned work without letting a script invent a successful timer firing or target an arbitrary attempt. A restart in this language is orderly shutdown with lost answers and a new boot ID. The separate process-death tests still matter.

The two-caller example also needed an independent decision about the receipt. Supplying whatever the program expected would make a matching error in the caller and Writer invisible. Instead the test author gives an exact pair of a queued item and an authoritative record. Changing just that record rejects completion. This remains a test oracle. No claim about an actual provider follows from it.
