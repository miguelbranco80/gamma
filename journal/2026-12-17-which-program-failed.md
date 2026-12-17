# Did the verifier even run?

17 December 2026

The hosted recovery job for `dbaf297` reported a JSON error in the [timeout mutation](../04-bench/automatic/recovery-dispatch.test.mjs). That test deliberately changes one adapter timeout from one second to six, only when a read gets reclaimed. The direct recovery check caught the edit. Passing that finding to review returned exit 1, the code expected for a real finding. But standard output was empty.

I reproduced this on a clean copy. Printing the child's standard error showed that the review process died loading a module. The new parallel request check imports [the shared TLC helper](../compiler/tlc.mjs). The [disposable host](../04-bench/automatic/recovery-fixture.mjs) only copied the compiler's `bin` directory and the runtime. Even an application with a single read could no longer load that copy.

Four tests now use one helper for copying the CLI and runtime. The mutation test requires a report and prints the startup error if it gets none. The same altered timeout now reaches review, which reports the exact mismatch from recovery. The ordinary decision samples still pass. We kept the assertions about both results. An exit code alone cannot tell us whether this experiment worked.
