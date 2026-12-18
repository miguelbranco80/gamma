# Would the old code have allowed this fee?

18 December 2026

I changed the fee in just one place. Every executable payment check uses that helper. All four still passed. At a gross amount of 815223253457 the approval request carried a fee of 8152232535. Yesterday's code required 8152232534.

The [new comparison](../04-bench/automatic/upgrade-guards/README.md#would-todays-code-pass-yesterdays-checks) uses the old compiled predicates with their own helpers. It asks about every new send, including retries. A changed field in the brief report needs both programs to commit the corresponding request under the same inputs. We can now give the operation, input, fee and rejecting rule on one line. Changing the calculation to two divisions by ten and renaming the helper preserved all four obligations.

How much of this has to be restated? I removed the contract blocks in seven candidate programs. Twenty of 21 direct operations could still satisfy the earlier requirements by construction across their send sites. In [Publish](../04-bench/exp5-publish/publish.gamma), the lookup was allowed to return a different blob. Restoring only the incoming check recovered the guarantee about the outgoing edit.

For these properties the code can carry most of the obligation. We still needed a trusted older version to say what should stay true. This experiment gives no reason to discard runtime validation. It also leaves room for a legitimate policy change, which deserves a human decision.
