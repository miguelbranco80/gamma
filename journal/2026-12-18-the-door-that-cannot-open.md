# The door that cannot open

18 December 2026

The model opened a door. The running program could only open it when the returned number differed from the requested door. The reply rule accepted only an equal number. All three matching pairs locked the door. The six mismatches failed validation and left the claim live. Each timeout locked the door too.

The [witness check](../compiler/bin/model/witness-exclusions.mjs) now starts with the [rules in the checked module](../compiler/src/refine/scalar/induction/reply_schema.rs). It applies each supported reply condition at its handler. When the predicate compares the reply to an earlier request, the projection can include all sites that issued that operation. It shares the immutable context and request fields. Earlier inputs and saved data remain separate.

[Tests](../04-bench/automatic/witness-source.test.mjs) retain the model trace, reproduce the SQLite behavior and replay the exclusion certificate. Removing the link to the actual reply makes the proof fail. Adding another way in keeps the witness open. A named result may be impossible even when the terminal state itself is reachable.

This change leaves the original model intact. It blocks a claimed witness only when induction rules out every matching outcome. An invariant violation in the model still fails the job. Tying a saved flag to the particular request in flight needs more information.
