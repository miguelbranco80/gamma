# Two v2 builds, one unopened v1 ticket

16 December 2026

We had tested upgrades by comparing v1 with v2. We had also tested refactors by comparing two programs at the same version. The missing case is a refactor of the migration itself while v1 tickets still exist.

In [the payment control](../scripts/refine-migration.test.mjs), the first v2 build reports the bank posting on a recording in progress. A one-line change swaps the posting with the authorization. The second v2 build reports the permit to the customer. Both start new payments identically. An unrelated filing example adds a required field to the declared old schema. The new reader refuses an existing v1 ticket before it can run the migration.

The [comparison](../compiler/src/refine/migration.rs) now retains the actual stored names before normalizing fresh decisions. For same-version review it looks for matching checked code including helpers and historical schemas. A second route checks both schemas and direct copies. Otherwise the gate stays closed. The original payment edit now names the field in `Recording`.

An unchanged bad migration can pass. Compare the original v1 release too. Removing its schema completely was already invalid, which the first run of the new controls reminded us.
