# Two verdicts, one build

The [first study](../04-bench/exp8-outcomes/README.md) tested two broken programs with a model built for the experiment. We needed the same failures to stop an ordinary build of a new program. [Verification](../compiler/README.md#checking-a-business-outcome) now discovers a reviewed outcome file beside the source. It explores the public decisions of the compiled client, then checks possible recipient histories with TLC. Both a direct confirmation and recovery across a closed SQLite store must succeed. The auditor can read those histories independently.

Changing only the payment ID to `"other"` still satisfies the control model. The new pass compares the outgoing body with the order and reports `AuthorizedWrite`. Repeating Pi's final write after losing the reply produces `Commit → UncertainCrash → Commit`. Neither change needed a new Gamma construct.

One test initially asked for an overall pass when the Pi recipient used a unique operation key. TLC disagreed. The row stays unique, but the retry loop can keep receiving timeouts forever. `Live_settles` fails. [The regression](../04-bench/outcomes.test.mjs) now requires a failed build and a passing outcome check on exactly that input. Dropping either verdict would lose information.

The recipient remains a model. The published arguments and the setup steps are examples. A field hardcoded to the only tested value can still agree with every observed request. That limitation motivates checking how the compiler obtained the field.
