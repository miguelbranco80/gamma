# Retire the driver, keep the algorithm

20 December 2026

The core used to import the entire earlier induction driver to get a few functions. That also loaded the ranking, request-limit and reply-count analyses. We still need them in ordinary verification. We do not need two drivers for the same core question.

I separated the [source checks](../compiler/bin/model/checked-plan.mjs), [candidate elimination](../compiler/bin/model/relations.mjs) and [clock and string margins](../compiler/bin/model/evaluation-limits.mjs). Both paths use these functions. Each owns its question inventory and final proof. The core also used to build an unused formula for every successful prefix of sibling expressions. A membership check suffices to detect a missing site. Assuming that formula when proving safety could hide an earlier failure in a compound expression.

Before the change I saved the three [CI cases](../scripts/core-checks.mjs). Afterwards I ran the new driver against those same archives. Payout reproduced 42 files, Writer and caller 54 and the caller upgrade 22. The checks included the recorded solver results, histories and model comparisons where applicable.

A separate regression run caught a missing local import in the earlier driver. After fixing it, all 104 checks in the combined selection passed. I also ran Writer with a module hook rejecting imports of the earlier verification drivers. Its subject and receipt checks both passed.

GitHub caught a stale path in the [argument swap test](../04-bench/automatic/decision-translation.test.mjs). Its disposable copy now removes the check from the shared module. I reran the test locally. Each source check caught the swap independently. With both disabled, the proof succeeded and SQLite recorded the wrong arguments.

This is evidence for a limited [retirement decision](../03-designs/verification-core/adoption.md#prototype-decision-20-december-2026). It leaves the existing outcome audits, ordinary verifier and historical tests in place. They ask additional questions. Removing a path requires accounting for its answers, including the failures it catches.
