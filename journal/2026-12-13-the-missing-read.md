# The read that never happened

13 December 2026

I wanted to know how much of [the proposed application code](../03-designs/decision-core.md) could actually run through the decision table. I parsed one settlement loop with a fixed pair of bank waits. I also parsed the pure Writer function and specialized it to the five caller positions in the bounded experiment. Both translations produced the same reachable states and edges as the corresponding explicit programs.

Then I let Writer return a read result behind a failed write. The classifier changed. The generated machine stayed byte-for-byte identical.

The test batch was held edit, read, write, held edit, write. It was chosen to put held edits on both sides of a storage failure. There was never a read behind a failed write. No schedule of those two batches could expose this edit.

Checking the pure function directly found 11,655 mismatches across 20,776 finite inputs. A refused write followed by a read sufficed. A separate edit that published a held edit behind a failure was caught in the concurrent model as intended.

I would retain two independent suites. Check data transformations across shapes and values. Use selected representative batches to explore races, interruption, recovery and ordering between jobs. A new rule about a data position needs a witness with that position reachable. [The complete models](../04-bench/decision-models.md) show exactly which distinctions made it through this translation.
