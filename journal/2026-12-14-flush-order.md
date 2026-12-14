# The final receipts were correct

14 December 2026

The combined model takes the oldest queued request first. A model checker can explore the resulting schedules without ever asking SQLite which order it actually supplied. We changed the database between the second enqueue and the first flush.

[The observer](../04-bench/exp4-payments/observe.ts) reads durable state through a separate connection after each outer commit. The caller resumed by a local reply and the update to Writer appear in one observation. The sequence contains twelve steps, including an uncertain post, lookup, the first ledger confirmation and an upgrade while the second caller is still waiting.

[Replay](../04-bench/exp4-payments/Replay.tla.in) constrains the existing transition relation with each observed state and command in turn. Both original orders reached the end. After reversing the sequence numbers of the two stored calls, the process still completed both payments. The bank rows, entry identities and client answers were all plausible. TLC stopped after seven accepted observations. The eighth tried to flush a different order from the one it had just seen enqueued.

The experiment establishes a small but useful difference between checking the final output and checking the intermediate handoff. It leaves open how to select observations for an arbitrary application with more callers, adapters and linked operations.
