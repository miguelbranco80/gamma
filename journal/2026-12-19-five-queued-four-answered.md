# Five queued, four answered

19 December 2026

One execution reached five bank requests and five calls to the adapter. Its fifth reply was still missing. Another execution settled the fifth attempt and left a lookup pending. Requiring the lookup maximum on those samples would have failed even though the program could reach it.

I tried counting deliveries as a search objective in the same transition graph. The solver proposed a 19-decision run. The actual runner observed three uncertain payment attempts and two payment timeouts. The lookup responses alternated between timeouts and missing records until the last lookup found the payment. All five lookups settled.

Two controls prevent overstating this. A reservation can expire before the adapter sees anything. In [one run](../04-bench/automatic/core-pump.test.mjs) four such expirations give four claims, zero calls and four settlements. In the opposite direction, [a reclaimed read](../04-bench/automatic/core-transport.test.mjs) gives one claim per generation, two calls and a single settlement.

The [CLI](../compiler/README.md#how-far-does-a-command-count-travel) now requires the upper bound and the observed maximum at the requested boundary. A lookup observed five times supplies no ceiling on how many times a recovering worker can try it.
