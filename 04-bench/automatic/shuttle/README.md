# How many seats did we actually reserve?

> To reproduce the commands including `correction.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shuttle/README.md) at `374f09b4`. The rebuild retired those review scripts.

A school asks for a shuttle for 14. Four more people join. Now the
teacher needs 18. The depot offers a 20-seat bus and confirms that the
original request was for 14. Book 18.

[The program](trip.gamma) keeps that first number to check the quote,
accepts corrections until booking starts, and checks the reservation
before showing Ready. The same trip can legitimately involve three
different counts. All have the same type.

From the repository root after the standard setup with Node 24, Rust,
Java, TLC and Z3, run

```sh
npm ci
npm run build:compiler
b=04-bench/automatic/shuttle
node --test "$b/shuttle.test.mjs"
d=$(mktemp -d)
node "$b/reviews.mjs" "$d/reviews" original
cat "$d/reviews/brief/pair/original/review.txt"
node "$b/follow.mjs" "$d/reviews" "$d/replayed"
```

Omit `original` for all 26 invocations. Every invocation gets its own
directory with [one source file or two](reviews.mjs). No command reads
the expected results. The [six edits](edits.mjs) each replace one
expression. The final one is equivalent.

## What the school and depot saw

[Twenty independent schedules](cases.json) give, in order, a name,
opening count, corrections, quote, booking reply, expected booking
request, seats recorded by the depot, message, displayed count and
an optional correction after booking began. A quote pair contains
the original count echoed by the provider and the bus capacity. A
numeric confirmation overrides the count requested. A dropped reply
can leave a real reservation at the test depot.

[The host](trial.mjs) claims the quote before dispatching corrections.
It checks the generated screen, opens the machine store twice more,
inspects settled commands and checks a separate SQLite booking record.
A command over capacity receives a refusal. The [test](shuttle.test.mjs)
also tries a depot that records one more seat than it reports.

| Edit | Failing schedules | Wrong request | Wrong depot record | Same final screen despite a mismatch |
| --- | ---: | ---: | ---: | ---: |
| Unchanged | 0 | 0 | 0 | 0 |
| Book the original count | 10 | 10 | 7 | 4 |
| Book capacity | 10 | 10 | 7 | 3 |
| Test fit against the first count | 3 | 3 | 2 | 1 |
| Compare quote echo with the latest count | 12 | 11 | 10 | 3 |
| Accept a partial confirmation | 2 | 0 | 0 | 0 |
| Reverse the operands and the comparator | 0 | 0 | 0 | 0 |

Of the 37 mismatches across 100 schedules with a single bad edit,
eleven leave the expected final screen intact. After a change from
16 to 23, a bus with 20 seats should be declined immediately. Testing
the old count sends a request for 23. The depot refuses it. The screen
says Full either way.

A different edit sends the correct request for 15 and the provider
really reserves 14. The school sees Ready for 15. A check of the
outgoing command alone misses this failure. In the separate adapter
control the command and receipt both say 18, the notice says Ready
for 18 and only the depot table reveals 19.

## Read the change through to the depot

At `842af940`, every single file was analyzed.
Comparing releases reported all five bad edits changed and the rewrite
preserved. The short single-file reviews of `original` and `capacity`
were identical. In the opening example the first reserves 14, the
second 20. The full single-file reviews name the two different sources.

The short paired review of `partial` showed Call depot changing to
Ready. The full review explained why that mattered. The group grew
from one to two and the depot confirmed only one seat.

[Follow the paired examples](follow.mjs) to see the effect in fresh
stores. The script checks both source digests and replays the reported
inputs. When a trace stops at a request, the test depot finishes the
trip by accepting an order that fits and declining one that doesn't.
The output records both the reported difference and that additional
simulation. The script handles the witness shapes seen in this study.
A different search result can require reviewing a new shape.

### What fits in the paired brief

With [the input path](../../../compiler/bin/model/paired-path.mjs), the
five short reviews now give every startup value, correction and reply
in the changed example. The five reports together grew from 26 to 35
lines. In the partial case both releases have a booking for two
pending when the depot confirms one. In the capacity case the same
offer of two seats for one person leads to different orders. All five
examples keep exactly the original inputs and differences.

Run `node --test 04-bench/automatic/paired-path.test.mjs`. The test
recovers inputs from the printed text and checks both real outboxes,
including the attempt number. A separate example answers the second
of two calls to the same service. An incomplete build reference,
omitted enforcement or a stale replay digest suppresses the detail.
Long values or paths may still get the compact summary. These counts
measure what a reader can reconstruct. Reading time remains unmeasured.

## Which count is required?

Run `node --test 04-bench/automatic/shuttle/correction.test.mjs`.
This [induction](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-history.mjs)
keeps two extra numbers in the proof. One begins at the launch value
and changes after every handled correction. The other remembers the
argument of an actual queue. A separate counter records how often that
operation has been queued. Nothing is stored in the running machine.

The [queries](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-proof.mjs) ask
whether a committed decision could queue any other value. They then
look for a decision that takes the selected exit without its conditions
and a decision that meets all the conditions yet takes a different
exit. Exact means both searches for a difference were unsatisfiable.

For the seven programs, let L be the latest handled count or the
initial count before any correction. All rows concern committed
Offered in Finding and Confirmed in Booking. The queue must have no
earlier booking and the confirmation must have exactly one.

| Program | Asked must equal | Capacity must cover | Order equals | Ready exactly when the confirmed count is |
| --- | --- | --- | --- | --- |
| Base and reversed | Initial | L | L | Equal to the order |
| Original | Initial | L | Initial | Equal to L |
| Capacity | Initial | L | Offered seats | Equal to L |
| Old fit | Initial | Initial | L | Equal to the order |
| New echo | L | L | L | Equal to the order |
| Partial | Initial | L | L | At most the order |

Every row is checked without the other programs. One guard may make
two equations true. In Original the order equals both the initial count
and the depot's echo. An equation alone says nothing about which
operand was copied.

[Controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shuttle/correction.test.mjs) include corrections for another trip, a
special case at 47 and an additional condition on the bus name. A
necessary condition can still be insufficient. The checks consider
valid committed decisions after a fresh start. They cannot establish
that a given path can actually run, that another system honors a
request, or that the school wants that particular rule.

### A live read with two revisions

Run `node --test 04-bench/automatic/shuttle/read-live.test.mjs`. The
[search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-search.mjs) prefers
distinct numbers. The [runner](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-runs.mjs)
requires the quote to be dispatched before the first correction and
to survive both changes. The [observations](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/correction-observations.mjs)
check requests, attempts, commands and input order after every commit,
then evaluate each claimed comparison directly on those values.

In all seven programs one became two, then three. The service offered
four seats. One run stopped with the booking pending. Four fresh runs
continued with one, two, three or four confirmed. The desk asked for
one seat in Original and four in Capacity. Both announced Ready for
three and told the school to call the depot on an exact receipt for
their order. Partial announced Ready for one, two and three. These
35 runs and an extra confirmation of five for Capacity use simulated replies. [The independent trial](trial.mjs)
separately measures what was recorded at the depot.

All inputs use time zero. Contracts remain enabled. When the selected
ticket is blocked or no distinct numeric example fits, this search
can remain empty.

## Read a single program

```sh
d=$(mktemp -d)
b=04-bench/automatic/shuttle
compiler/bin/gamma review "$b/trip.gamma" --brief --out "$d/review"
z3 "$d/review/current/correction-1.smt2"
node --test "$b/review.test.mjs"
```

The [one-file review](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/corrections.mjs)
needs the program alone. Its first four lines state what latest means,
when the depot gets a booking queued, what goes in it and what the
desk requires for Ready. The last two examples share the same history.
The listed confirmations are alternatives in separate databases. The
open question for a school is which rule it wants.

[The CLI test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shuttle/review.test.mjs) starts seven isolated programs,
reads and rechecks the solver results, then compares the first four
lines. They identify six distinct sets of rules. The two equivalent
programs have the same six findings. It also tries a bus-name exception,
a stale caller input, an altered proof and an edited report with a fresh
JSON checksum.

`evidence.corrections` records the claims, attempted paths, committed
histories, assumptions and per-query answers. `rows[0]` concerns the
queue. Later rows concern a particular terminal reached by the named
reply. `unique` checks zero prior queues at the order and one prior
queue at the receipt. `exact` checks necessity and sufficiency. A
shorter condition in `sufficient` has its own sufficiency check. Each
printed terminal also needs a concrete replay reaching it.

The example search covers an initial read, one or two revisions and
a write on the read reply. It prefers different small quantities at
time zero. At most four proofs, 24 candidate paths and 40 fresh stores
are tried. Handlers in deferred, local, task and keyed-reply machines
are outside this review. Missing examples and inconclusive comparisons
give no assurance. The script includes a digest tying its claim and
observations to the source checks. This detects stale files. It provides
no authentication against rewriting the entire archive.

### When a reply is called latest

Run `node --test 04-bench/automatic/shuttle/correction-names.test.mjs`.
The [banner printer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/shuttle/correction-names.test.mjs) queues four after
the customer asks for three. `Die.estimate::latest` is the name of
a reply. `latest` on its own refers to the last handled correction.
Here `caller.Start.initial` can change the order again while the write
is in flight. After changing it to seven, a receipt giving three sends
the job for review. A receipt giving seven and echoing the original
one lets the job finish. When a reply field itself is named `latest`,
review writes `reply.latest`.
