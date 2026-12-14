# Whose progress did we check?

The first version of the publisher waited for a local catalog after checking a file. I asked TLC whether a task at that wait would eventually return. The model took the file-present branch, advanced the abstract clock once and stuttered forever. The prose assumption that a worker always responds made no difference.

That result is useful. There is no catalog in the single-task model. Assuming every local reply automatically would hide exactly the question we care about when two clients share a worker.

We added an explicit [weak fairness clause](../QUICKSTART.md#10-contract-checking-a-model-with-tlc) for a task waiting on a local port. The same eight-state caller then passed with a third fairness condition, listed separately in the CLI output. A [smaller test](../04-bench/verify-cli.test.mjs) requires both the failing unconditional check and the passing conditional check. Unknown and remote operations are refused.

This tells us that the caller will complete if continuously enabled answers arrive. The claim about the worker, its queue and the external repository is still outstanding. A composition check must justify delivery using their behavior. Assuming a local reply at that level would make the experiment circular.
