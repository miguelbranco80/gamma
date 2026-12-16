# Job 37 became job 1

16 December 2026

The [identity check](../compiler/src/verify/forward/identity.rs) follows bindings in the source. Could a generated command still disagree? We tried `let id = send Jobs.drain(id, timeout: id)` inside a branch, with the outer ID set to 37. This is poor naming, but the expression on the right reads the earlier binding. Only later expressions should see the new attempt.

The old TypeScript emitter allocated the attempt into `id` before building the command. On the first attempt the stored handle held 37 and the command held 1. The delivery check correctly refused the answer. That was too late to stop a command for a different job being sent. The same mistake changed the timeout.

Reusing a name in an ordinary helper also caused a duplicate declaration. Two nested matches on a single line could use the same private temporary, leaving the inner case reading an uninitialized variable. All three cases are now [client tests](../04-bench/automatic/bindings.test.mjs).

[The emitter](../compiler/src/codegen_ts.rs) evaluates a reused binding in the old scope and opens a nested scope for subsequent statements. Compiler temporaries are distinct from program names. The repaired client saves a request for job 37, with a timeout of 37 milliseconds and attempt 1. This is another reason to observe actual queued commands even after proving relationships at the source level.
