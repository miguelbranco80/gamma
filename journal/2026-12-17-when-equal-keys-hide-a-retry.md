# When equal keys hide a retry

17 December 2026

Give the request and the photo the same ID. A program can switch from
looking up the request to looking up the photo on the second attempt
without anything visible changing. Merely rerunning that example
will keep confirming that the requests agree.

[Single-file review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-field-changes-on-retry)
now tries to show both outcomes. It changes one start field and runs
both histories against SQLite. The same saved data at both calls
within each run rules out an intervening edit of the saved recipe.
One argument differs between calls. Give the inputs the same value
and that difference disappears. An intentional backup pager also
produces this evidence.

There is a subtle qualification. The photo service takes the request
ID on an earlier save. The supply example has a similar dependency.
Requiring every earlier call to match removed both examples. Omitting
that fact would make the experiment sound stronger than it is. We
keep the histories, explicitly mark the changed earlier request and
pin the simulated replies. Real services can answer differently.

Four of 77 eligible [historical edits](../04-bench/auto-holdout/README.md)
gave an example. Existing output already showed differing arguments.
This adds a way to reproduce when the difference becomes visible, and
a reason why an ordinary test can miss it.
