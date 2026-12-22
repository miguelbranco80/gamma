# Where did the posting go?

16 December 2026

In the [two payment releases](../04-bench/exp4-payments/README.md), a private permit gets a clearer name. We could show that fresh decisions agree when explicitly excluding the five newer enforcement rules. We could also check the old and new declarations. Neither checked the origin of the value written into each field of a saved frame.

An independent reviewer swapped a posting and a permit in the `Recording` migration. The [store](../scripts/refine-migration.test.mjs) reopened the task, accepted the migration and let the public view return the permit. There was no change in the view code.

There is a useful property we can ask for without a theorem from the author. Across a refactor, each saved field must receive its corresponding old value, including through a private rename. [Check all arms](../compiler/src/refine/migration.rs) against the real previous schema. Even a whole-frame copy can be wrong when two private names trade places.

This result is deliberately narrow. A new representation or a computed migration might be perfectly good and requires a different argument. We still need protocol compatibility and [restart tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#upgrading-a-saved-instance) for the other things that survive a deploy.
