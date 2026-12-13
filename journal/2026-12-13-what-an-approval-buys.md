# 2026-12-13 — What does one approval buy?

Yesterday's [decision](../03-designs/evolution-decisions.md) was to try sealed capabilities before adding dependent types. We had blurred two decisions. Which machinery should we implement first? What would we want to *say* if checking it were free? Postponing the first needn't constrain the second.

The [Idris and session types reading](../02-studies/authorization-and-linear-types.md) helped. A type depending on a value is easy to explain. “This receipt belongs to that operation” is clearer than the current return type of a string. The more difficult question is which value names the operation through an upgrade, and what evidence lets a decoder recover that relationship. Agents might write most of the proof. A reviewer still has to notice that a theorem indexed only by amount permits swapped receipts.

The biggest surprise was finding the wrong-amount and double-charge examples together in a 2012 paper. Our interesting case starts one step later. Suppose the bank paid and the reply disappeared. If approval buys one packet, the first timeout leaves us stranded. If approval creates one durable operation, the operation can survive multiple attempts. It can even outlive the worker that began it.

That gives us a candidate for the linear resource and a reason to draw the ambitious design now. It leaves open how much of the type theory ordinary application authors should see.
