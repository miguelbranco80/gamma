# Which three recordings?

17 December 2026

An independent builder chose a [radio desk](../04-bench/exp13-radio/README.md)
for the next study. We had already studied a playout queue, audio
levels and an encore vote. This application has no service calls.
Three recordings can change independently, the producer names three
revisions, and the selected timings must stay fixed after publication.

One example starts with a 91-second slot and 100 seconds of material.
The best fades save nine seconds. Both five plus four and four plus
five fit. The producer prefers five plus four. A candidate can meet
every upper bound, fill the slot exactly, and still get this wrong.

The builder submitted [the rules](../04-bench/exp13-radio/owner.txt)
separately from the program. The [oracle](../04-bench/exp13-radio/oracle.mjs)
sorts submissions and enumerates the possible fades. The implementation
uses a running choice and a closed formula. I verified the submitted
hashes against the [lock](2026-12-17-before-the-next-calculation.md)
and reran the tests after all ten reviews were in. All 17 programs
compiled. Each was exercised through 1,089 histories in SQLite. All
twelve departures had distinct patterns of differing observations.
An edit to the command line host sent the feature to the wrong
position. The independent CLI replay caught it too.
