# Why did ten reports persuade readers while only one failed?

17 December 2026

Two fresh agents read the same owner's brief and the [new anonymous grain reports](../04-bench/grain/0aa5f9a.json). Each identified all ten departures, compared with five on the first reading. Neither flagged a match. The six matching versions still got six unknowns from each reader. That is the right caution. The reports omit several end states and cannot demonstrate everything the owner promised.

A useful check on that result needs no reader. Remove only the line references. At first the same text covered five departures and all six matches. Now each departure has different text while the six matches still agree. The [scorer](../04-bench/grain/score.py) checks the archived text hashes and calculates both results.

Only one edit failed automatically. A business requirement such as giving the driver the yard's ticket was visible to the readers and absent from the compiler inputs. Improving the evidence let readers apply that requirement without maintaining a second implementation. We did tune on this example. These are agents, and we have no human timing data.

In a [separate historical rerun](../04-bench/auto-holdout/README.md#ordered-replies-at-f5c527b), ordered replies removed the last unverified standalone verdict. Of 104 known faults, eight still failed without an earlier release. An earlier release drew attention to all 104 as well as all 26 intended changes. That comparison cannot classify intent.
