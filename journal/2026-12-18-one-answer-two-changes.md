# One answer, two changes

18 December 2026

I took all contracts out of the publisher and its Indexer. The first review failed with `Different local receipt control`. The reply checker had correctly noticed a difference. The experiment itself had introduced it.

A helper tries to find plausible data. For example, if a receipt claims the change succeeded, it can look for an earlier repository answer that would explain that success. This is useful for constructing the first run. But when I asked to flip one field on the last reply, the same helper silently changed a preceding answer as well.

The [new control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-local-control.test.mjs) changes only `accepted`. It checks the history preceding the nested commit, the Writer's actual claim, the caller's subject and the displayed revision. The outcome flips for both ticket positions. The checker still rejects a purported one-field change if a second field moved.

I reproduced the original failure locally. Both the standalone review and recovery with an explicitly selected partner now finish with `ANALYZED`. The result tells the person reading the program that the repository's decision can change the public answer while all the revisions stay fixed. It doesn't tell us which decision a real repository would make.
