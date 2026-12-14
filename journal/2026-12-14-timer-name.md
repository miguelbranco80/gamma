# The hour elapsed immediately

14 December 2026

We wanted to compare two releases by looking at the saved work each state could receive. That comparison requires one interpretation for a name. A small program declared a public event called Expired and also armed a timer called Expired for one hour.

The compiler accepted both. The generated client exposed an `expired` method. With the test clock frozen at 10 milliseconds, the stored wake time was 3,600,010. Calling the method immediately moved the machine to Done. The deadline check was intact. The public event had reached the same handler through a different input channel.

Another probe put two handlers for Cancel in one state and two migration arms for Running in the same upgrade. The checker accepted them. A switch, a map keyed by input and a disjunction of possible actions can give three different interpretations to that source.

[The checker](../compiler/src/ambiguity.rs) now rejects these collisions. [The runtime regression](../runtime/tests/transaction.test.ts) uses a machine with the older overlapping channel lists and requires the public call to fail. Advancing the clock by an hour still allows the real timer to fire. This guards a name collision. Ordering a valid timer against a simultaneous external reply is a different policy question.
