# Which decision was this?

In [the previous test](2026-12-15-one-terminal.md), two programs with opposite meanings produced identical TLA+. A public status had lost its relationship to the decision. [Boolean abstraction](../02-studies/verification-coverage.md#preserving-the-answer-to-one-question) suggested retaining one fact without modeling a repository of files.

A policy can now ask whether a handled reply had a particular value in one Boolean field. The [exporter](../compiler/src/codegen_tla/replies.rs) supplies both choices before looking at the application. The field can still be observed after deleting the conditional or the payload binding. Each choice leaves a history fact. Both may become true after retries. The report names this step’s actual choice separately.

The [experiment](../04-bench/reply-flags.test.mjs) compared four equivalent handlers and all four assignments to the two incoming fields with compiled SQLite runs. All sixteen agreed. Five erroneous handlers failed, including one using a saved field with the same name. A grouped reply, retirement by ignore and reuse of the operation have separate tests.

We then removed an answer, misrecorded a choice, changed a trace label and erased the selection table. An implication about the reply tag survived. The [independent checker](../compiler/src/verify/coverage/tests.rs) rejected all four. It still shares the branch analysis with the exporter. A separate execution remains valuable. The observation covers neither arbitrary reply records nor the correctness of the issuing service.
