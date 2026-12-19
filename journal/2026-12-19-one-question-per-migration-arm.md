# One question per migration arm

19 December 2026

The old [planner](../compiler/src/refine/migration.rs) stopped at the first migration expression it could not translate. This was conservative about a release verdict. It also discarded counterexamples we could have given the author. Moving an awkward expression above a change of owner could make the change disappear from review.

The [control](../scripts/refine-migration.test.mjs) uses a filing service with five states. One arm appends text and another changes the terminal tag. Between them, a third arm recomputes the owner ID. Copying the receipt ID there now produces a typed example and its own solver file. Rewriting the owner computation equivalently produces a proof for that arm alone. Both releases still fail the whole migration requirement.

We still check versions, readers, terminal markers and matching state shapes before splitting up the work. Those determine the question for every arm. Once they agree, each old state has a direct copy, a calculation or a recorded gap. This matters if we use an individual failed calculation to guide execution. Another unsupported expression should neither hide the target nor justify an overall answer.
