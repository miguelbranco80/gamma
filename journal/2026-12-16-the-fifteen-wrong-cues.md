# The fifteen wrong cues

16 December 2026

The normal playout reply and the lookup after a timeout both return a cue. In the [rival change](../04-bench/auto-holdout/radio/README.md#what-did-the-lookup-accept), one check still requires the entire cue. The other accepts any receipt with the same track. A reviewer looking only at normal submissions can miss the difference.

The source proof understood record equality in some helpers but left a direct comparison in a handler undecided. The [checker](../compiler/src/checker/equalities.rs) now supplies the declared fields of both operands for that comparison. The expression's identity matters. Two identical comparisons can occur on the same line with different types. If a member is missing from either projection, assuming the remaining fields were enough would recreate the mistake in the edited application.

We verified the two handler conditions separately with Z3, then tried every subset of changed receipt fields in [128 SQLite runs](../04-bench/auto-holdout/radio/reply-guards.test.mjs). Only the lookup changed. Fifteen previously conflicting replies now scheduled the track.

The owner requirement remains independent. The facts available from the program alone are which fields it compares and which states those comparisons permit.
