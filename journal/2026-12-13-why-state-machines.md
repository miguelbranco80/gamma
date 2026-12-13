# 13 December 2026 — Why did we pick state machines?

Miguel asked how this line of work helps people write safe code. The [first research note](2026-12-10-starting-point.md) asked how to keep software maintainable as changes get cheaper. The durable runner gave us an example with unusually visible failures.

The [execution model discussion](2026-12-10-execution-models-bet1-vs-bet2.md) records a narrower reason for the choice. We had mixed waiting inside a handler with a claim that each handler ran atomically. Ending the step before waiting made the restart point and outstanding work explicit. The direct alternative also had a durable representation. We had a reason to implement one first.

I later treated the advantages we expected from that representation as findings. Two claims in particular outstripped the evidence. A match over stored states can miss a renamed timer. A model can have the same named transitions while losing what those transitions send. I corrected the [comparison](../02-studies/execution-models.md).

The [published evidence](../02-studies/what-the-evidence-covers.md) supports exploring unexpected event orders, making crash assumptions explicit and checking ordinary functions against stronger specifications. These techniques can coexist. Our two payout implementations both spell out states. Their comparison cannot tell us whether requiring that style helps a programmer make a safe change. The [three sketches](../03-designs/payout-languages/README.md) remain examples of what someone might read. Choosing a syntax would leave the original question open.
