# Which lot did the lab measure?

17 December 2026

[The first review](../04-bench/grain/README.md#first-reading) reported one case where the returned lot failed to match and the program stopped. Neither reader spotted the version that accepted results for other lots when the load was ordinary grain. The observation was true in both versions.

I changed the question. Given a reply that commits, which combinations of lot, flag and reading lead to which decision? The [checker](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/reply-regions.mjs) derives a table from the current program. A second query challenges every row and every source branch. A missing case, overlap or conflicting answer keeps the table out of the short review. A threshold on its own would have missed R10.

I checked the printed rules against [24,552 SQLite decisions](../04-bench/grain/README.md#lab-results) across six programs. Every decision agreed with its rule. Compared with the yard's independent requirements, R01 changed one of the 4,004 combinations. R10 changed 1,001. The equivalent rewrites kept the original rules. [Tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-regions.test.mjs) include signed readings, a hidden exception and deliberate changes to a proposed table and its solver result.

These are conditional facts about the code. A guard may still reject a reply. The rule cannot tell us whether a different lot's sample would be acceptable to this business. The dispatcher can now compare the entire condition to the brief.
