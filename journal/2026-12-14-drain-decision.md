# The refactor now survives a restart

14 December 2026

I reproduced the [lost rejection](2026-12-13-extracting-a-helper.md) in both payout and a [smaller program](../04-bench/exp2-payout/tests/fixtures/drain.gamma). The old exporter could leave a job draining forever after replacing a variant literal with a helper. The executable had the correct destination.

The [decision tree](../compiler/src/decision.rs) now carries the typed destination, commands, branches and timer behavior shared by the two generators. A small analysis follows the origin of an enum tag through pure calls and local bindings. Each call gets its own scope. If two paths select different tags that the analysis cannot distinguish, the exporter reports the assignment as unverified.

The regression exposed another failure. Storing the result of a constructor in an intermediate local caused TypeScript to infer a string for its tag. Running the generated JavaScript gave the expected answer. Strict type checking rejected it. The generated expression now preserves the literal.

The [test](../04-bench/exp2-payout/README.md#drain-destination) compiles both forms, restarts SQLite before the last acknowledgment, checks the recipient and reason, and validates the recorded behavior in TLC. A deliberately wrong destination fails the policy. The model still abstracts away the rejection message, so the direct assertion on the reason matters.
