# The same handler can read two different words

18 December 2026

The [independent guard check](2026-12-18-one-integer-disagrees.md) introduced a regression in `verify`. We reproduced it on the clean checkout of `9ce5d501`. A caller can enter one word, save it and enter another. Two inputs can spell `ab` together. Repeating the same word twice cannot. We had a working proof of that distinction.

The witness analysis declares variables for sequences of UTF-16 units. I put the new comparison, which only accepts plain integer and Boolean definitions, on its path. It declined the sequence declarations. That made the existing witness proof unavailable and lost the refusal of an impossible goal. The [test](../04-bench/automatic/witness-source.test.mjs) expected the command to fail and caught a zero exit.

Keep the witness analysis on its own proof when it needs sequence declarations. The comparison of plain scalar decisions still rejects extra solver assertions. None of the sequence assumptions count toward an independent scalar check. The four focused word tests passed again, including independent inputs, shared helper arguments, an interrupted proof and a target too large to analyze. The original test expectations stay in place.
