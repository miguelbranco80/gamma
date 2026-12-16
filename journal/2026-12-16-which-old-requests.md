# The room that became inadmissible

16 December 2026

Both versions of the room service have the same commands and reply handlers. The candidate adds an exception for one room. We wanted to know whether a still-valid old reservation could run into a new check. Looking for that room among a few sample tickets would be a poor way to find out.

We [compare](../04-bench/automatic/upgrade-guards/README.md) the rules for commands and for answers separately. The immutable context is shared across versions. Both sides must accept the same request before a difference in reply admission can be meaningful. Each check asks for a shared example, a previously admitted value that is lost and a newly allowed value. We check any candidate differences with the generated protocols, including the behavior of their actual helper calls and eager arithmetic.

The [tests](../04-bench/automatic/upgrade-guards/admission.test.mjs) illustrate why comparing the text of a rule gives little assurance. Changing only a helper can reject a narrow range of paper numbers. A rewrite with renamed bindings can still preserve the rule. There is another distinction to test. A machine can admit requests it has no way to produce. We need to recover an actual old execution before calling such an exchange a broken upgrade.
