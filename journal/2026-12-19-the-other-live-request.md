# Which request is left?

19 December 2026

Send 1 and 2 to the same service. It has to echo the value it received. Save the first answer. When the second arrives, divide 100 by the difference between the two.

I had a proof for one request and lost the argument as soon as a second was outstanding. Even proving that both replies belonged to the set {1, 2} would be insufficient. That admits answering 1 twice.

The [decision relation](../compiler/bin/core/delivery.mjs) now chooses one live row, checks the reply against its fields and removes that row. The same choice flows through the handler. The remaining argument differs from the saved answer. That relationship survives the separate induction check. In SQLite the two completion orders give 100 and −100. Sending 1 twice or weakening equality to `answer <= sent` causes an actual division by zero on the second reply.

I also tried overflowing the field storage. Its width must never become a premise that a fifth request cannot exist. The [controls](../04-bench/automatic/core-delivery.test.mjs) compare possible outcomes against deleting each array element in turn, with and without appending a replacement. At five and six requests they require every real move to remain available, including when a previously hidden value moves into view. The [temporal table](../compiler/bin/core/finite.mjs) still needs its own checked population limit.
