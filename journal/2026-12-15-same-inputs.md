# What changed when the input stayed fixed?

We compared `a71e7f7` and `c810d07` using the same TLC 1.8.0 jar in [28 local runs](../04-bench/verification-results.md). On three inputs the original question was enough. A timer that is always replaced, a remote attempt that is always cancelled and a state that changes after startup all produced counterexamples with the updated compiler.

Reversing the publication decision still generated identical control models for the correct and broken programs under the old policy, on both compilers. Selecting the Boolean reply field and the public answer in the new policy made the difference. Changing 100 to 1 on a compliance request and changing six days to eight both survived even the updated payout policy alone. The requested source and window checks distinguished them. Resetting the retry counter broke the new public answer rule before the sixth request. Checking the limit separately found the sixth request too.

The result suggests a practical division of labor. Gamma should preserve the meaning of the question on every supported program and stop when it cannot. An application owner supplies the independent expectation about the amount, decision or deadline. A host with a separate record can then compare the order and what a service actually did. The three kinds of evidence answer different questions.
