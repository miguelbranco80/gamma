# Check the record after the edit

16 December 2026

A service can return a perfectly valid row that the task cannot use. In the [lookup example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluation-validators.test.mjs) a result arrives with `active: false`. The task asks for `Active` as it resumes. The actual decision throws before reading a single field and leaves the claim dispatched. The old inventory missed that question.

We now keep an [extra check on the entire value](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-whole-record-meet-the-promise), including inherited conditions. Editing a field can repair one problem while leaving another. Turning on a flag cannot put two limits in order. For reads we can also use the predicates verified before a fresh commit. They remain absent when reasoning about arbitrary snapshots.

A separate scratch comparison made 43,200 reads across 12 programs. For 144 result checks, 32 had safety proofs and 111 had failures in the independent examples. One was unreachable. A second comparison checked 900 starts with a refined state. Of those, 440 committed. All 72 questions stayed open for arbitrary snapshots. Fresh writes gave 12 proofs, 52 cases with actual failures and eight cases outside the reachable inputs.

These results concern declared types. Whether an inactive colleague should be allowed to take the assignment still needs a decision.
