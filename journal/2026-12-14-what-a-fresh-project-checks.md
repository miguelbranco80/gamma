# What a fresh project checks

Running a special experiment is a poor way to make a safety property survive the next edit. A new [parcel project](../compiler/starter/README.md) now includes an outcome file and requires its name in `npm run verify`. The event-only pickup project has no recipient and keeps its existing checks.

The parcel desk recognises two parcels. [The new test](../compiler/starter/desk.test.mjs) places two orders through the generated service, waits for the visible results and reads the desk's own SQLite file. It constructs the authorizations using the original scope, request IDs and parcels. The ledger contributes the two printed labels, and the caller contributes its two public ticket values. `gamma audit` compares those three observations using the project's rule. This path works without Java or installed workspace dependencies.

With TLC available, change just the lookup key to `"other"`. The edited project still passes `gamma check`. [The installer test](../scripts/starter.test.mjs) requires `AuthorizedLookup` from the project's verification command. Deleting the rule must then fail for the missing name, even with correct source restored.

Both examples represent accepted parcels. A separate control policy still has to check the decision to print in the first place. Changing the unknown-parcel branch to proceed fails that policy while leaving the two accepted parcels unchanged.
