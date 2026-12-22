# What did we save before showing the ticket?

17 December 2026

The yard got the correct lot and bin. The driver saw a ticket field that faithfully displayed the saved code. [R12](../04-bench/grain/README.md#booking-tickets) still got 54 of the 98 scenarios wrong. The assignment entering Ready had stored the original lot in place of the yard's reply.

The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/display-fields.mjs) now connects two facts. The checked public reader copies a field directly. Each branch reaching that terminal from the named reply must agree on the field's equality with one input. Both compiler exports must agree on the copy. The proof asks if any such branch can assign a different value. The original gives `v1.ticket = reply` and R12 gives `v1.ticket = start.lot`.

I require two actual reads with an identical launch and prefix. Only one reply field changes. A changed adapter, a wrong generated view and an altered solver question each broke the expected agreement. [Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/display-fields.test.mjs) also exercise a weather station with three differently named fields and a branch that goes wrong at a single weight.

This leaves a deliberate limit. If the program only accepts a reply equal to the lot number, both equalities could hold. I withhold a claim of a unique match. The checker has no rule that a ticket must differ from a lot, or that every booking must reach this screen.
