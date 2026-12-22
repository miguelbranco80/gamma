# Two facts from the same answer

16 December 2026

A service returns two bits. The application saves `open = may_open && has_key` and `keyed = has_key`. The old model could lose their relationship. TLC then reported a stop in `open && !keyed`. It also refuted an invariant excluding that stop. Both conclusions depended on a combination the application cannot save.

The [model](../compiler/src/codegen_tla/reply_inputs.rs) now splits one answer into up to sixteen assignments of at most four selected bits. The same assignment supplies every use on that step. Only one selected field can enter the optional `seen` history. Removing one combination from an exported graph must fail verification even if every single value and vertex remains.

[Independent SQLite tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/joint-replies.test.mjs) cover every assignment for two, three and four bits. Reversing a condition turns the impossible stop into a real one, reproduced through the runner. A second check on 80 programs compares 384 input cases to the generated action labels. We also [replayed the loss of a request bound](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bound-replay.test.mjs). It needed one particular combination behind seven unrelated fields.

The 22 earlier stripped programs retained their model text, configurations and graphs. That stability alone would have told us nothing about the error. It took a new application shape to expose it.
