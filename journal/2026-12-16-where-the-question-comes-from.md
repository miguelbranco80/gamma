# Where the question comes from

16 December 2026

A useful correction to my own framing was to stop treating every requirement the author can omit as one kind of inference. The [comparison of existing work](../02-studies/automatic-verification.md) gives several ways to avoid writing a theorem per application.

A rule about deferred input can be part of a language. A field relationship can come from the program. A reference implementation gives us something else entirely. Even without knowing how to calculate the fee, we can still ask whether this release calculates a different one. Choosing which old data and which visible answers correspond is part of that question.

The most useful warning came from the work on trace validation. Keeping every model state compatible with a real prefix is important when several paths look alike. The next input must extend the same history. Our [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) uses this idea on the exported graph. The execution samples have finite depth and incomplete data coverage.

For retries the closest analogy was work on serverless applications with modeled storage. A test about a named operation becomes much stronger once we know what the operation does to shared state. Two-phase commit concerns participants that actually implement a commit protocol. It cannot make an ordinary lookup revoke a message already in transit.
