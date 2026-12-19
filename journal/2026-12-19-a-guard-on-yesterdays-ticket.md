# Can a new guard refuse yesterday's ticket?

19 December 2026

The two releases of the payments task agree under `gamma refine --decisions-only --require-migration`. Their runtime rules differ. V2 adds checks on approvals, posting, lookup and local recording, plus a check on the answer. I gave the two generated validators one typed receipt with a different posting. V1 admitted it and v2 refused it.

That input tells us something about the interface. It tells us much less about Writer. The [new analysis](../compiler/bin/core/acceptance.mjs) applies v2's rules to v1's proposals without changing v1's delivery gates. It then checks Writer's proposed answers against the v2 caller rule. The four request checks hold on earlier sends. The answer check holds for this worker on the original subject under the new request premise.

The [most useful edit](../04-bench/automatic/core-acceptance.test.mjs) passed the payee as the operation in v1's local call. The conditional answer implication **still held**. It relied on a fact the original ticket might lack. Both the request and the dependent answer now stay open. Omitting the posting comparison in Writer opens only the answer. Changing the fee helper to divide by fifty opens all five.

This addresses the acceptance of earlier work. The actual store still has to preserve the ticket, caller, outstanding request and published answers while changing versions. The [release design](../03-designs/verification-core/changes.md) separates those obligations.
