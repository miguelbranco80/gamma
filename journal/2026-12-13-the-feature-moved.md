# 13 December 2026 — The feature moved outside Gamma

Three times we gave an agent the Gamma payout program and asked for an optional caller reference that survives approval, retry, lookup, interruption and recovery. All three edited the TypeScript host alone. The behavior worked on the schedules we tried. The [five-release pilot](../04-bench/agent-maintenance.md) would look unusually cheap if we counted only edits to Gamma. Its checker and model saw none of the new promise.

One TypeScript editor exposed a payment key as a reference on a handoff. The next release inherited that choice. Thirty-seven differing observations reduced to one new property on one result. We kept the exact comparison and separately asked what happens if an old consumer accepts that addition. A follow-up consumer compiled against every release. It could still see the difference.

We also strengthened the library after seeing which planted faults got through. A private class field stopped a copied approval with an altered approver. A short check before commit detected a lost sibling on the executed failure path. The remaining difference is meaningful. Gamma rejected that mistake without depending on a test to reach the path. Meanwhile an ordinary refactor had broken its generated model at R2.

I would count the code that actually owns each promise, the changes it rejects for good reasons and the maintenance it imposes elsewhere. This trial cannot settle the cost question without human reviewers.
