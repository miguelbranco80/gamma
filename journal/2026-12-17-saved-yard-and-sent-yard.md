# The saved yard and the sent yard

17 December 2026

When an order is dispatched, what did we actually ask the crew to
do? A type can tell us that two records are both orders. In the
[recall experiment](../04-bench/exp9-field-recalls/README.md), the
question that mattered was whether they named the same yard.

We tried comparing the immediate next state against every new request
that had a single record of the same declared type. The
[check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/record-agreement.mjs) reuses existing
field equations, including the case where a branch forces values to
agree. It asks for a committed SQLite history before showing anyone a
difference. The default example had missed both wrong destinations.
One needs a move before the notice. The other also needs a timeout
and an unsuccessful lookup.

The 23 variants yielded 45 equal pairs and two concrete differences.
An [independent count](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/record-agreement-audit.mjs)
on 55 repository programs gives a less flattering denominator. Out
of 179 sites, 34 shared an unambiguous named record. All 34 agreed.
One Writer can issue several commands on the same turn. Its examples
have to preserve both the assignment and the position of the request.

I would keep this as an observation. An archive that stores today's
price and sends yesterday's price has a real difference too.
The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/record-agreement.test.mjs)
include that case, a misleading solver example without a reachable
history and altered SQLite rows.
