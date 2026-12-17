# Six mistakes look just like five matching edits

17 December 2026

The second wildlife reading looked good. What happens if a new author
picks a domain, writes a brief and builds from the docs without seeing a single
review? The [radio station](../04-bench/aircheck/README.md) puts a producer and
one or two DJs between a proposed cut and a playout database. Its host can die
after insertion. We froze 18 anonymous edits and ran the camera reviewer on them.

Two fresh AI readers flagged four of eleven departures from the station's examples.
Neither flagged a matching edit. Why so few? Six mistakes print exactly the same
words as five matching edits. Even a reader who catches every distinguishable
mistake can flag at most five while consistently leaving all matching edits
alone. The recovery option still has that collision. Every single-file status
was `ANALYZED`.

Comparisons with the working original exposed all eleven. Four of the seven
others were proved preserved. One open example really does change a lower-level
decision. Reentering `Open` sets the `entered` bit on a rejected signature.
That matters to a runtime which can reset timers on entry. This state has none.

I reran the [342 histories](../04-bench/aircheck/replay.mjs) and both
[host mutations](../04-bench/aircheck/host-controls.mjs). All trace digests
matched. The three sets of reports and the ballots reconstruct their sealed
hashes. Count mixed groups in future readings as well as correct answers.
A proof of the playing length needs to reach the reader, and a reader still
needs the station's rule about excluding the two seconds of identification.
