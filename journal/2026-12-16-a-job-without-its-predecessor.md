# A recovery check in a clean checkout

16 December 2026

The [first split run](https://github.com/miguelbranco80/gamma/actions/runs/49911850022) finished two groups successfully. The third failed to import `payout-v2.ts` in the [ownership](../04-bench/authority.test.mjs) and [restore](../04-bench/restore.test.mjs) tests. Neither test could even start. The final required check failed as intended.

The complete local command runs the program checks first. Their TypeScript builds happen to leave the payment and publisher modules in place. The [group tests](../scripts/verify-groups.test.mjs) check the schedule and verdicts. They cannot tell whether an import relies on an earlier job's working directory.

Recovery now [builds those two workspaces](../scripts/verify.mjs) explicitly, with a separate result in its evidence. I extracted a clean archive, checked that neither generated module existed, installed dependencies offline and built the compiler and those workspaces without running the programs group. All 23 tests across the two affected files and the group controls passed. A complete hosted run will test the isolation again.

The recovery checks still run after a build failure, so a second problem can be visible in the same log.
