# Equal pixel ranges can print different errors

16 December 2026

An upper limit of 100,000 pixels is the same as fewer than 100,001 pixels for integers. Our comparison previously treated these declarations as different interfaces. The [new rule](../compiler/src/shape/bounds.rs) computes closed intervals on a deliberately small grammar. It only changes a copy used for checking. We tested 968 ordered comparisons against a separate table of accepted values.

One complication is worth keeping. When a validator fails, its message contains the predicate text. A formula could produce the same invalid number in two versions and still give the caller a different error. For fresh equivalence we therefore require a second check over the candidate's real calculations and views. A direct call with invalid input can still display a different rule.

One [control](../04-bench/automatic/refine-bounds.test.mjs) exposed a gap in the list of evaluations. A send with a nine millisecond timeout satisfies the transport's range but fails a declared limit of eight. The compiler now checks both conditions. The deliberately different errors block equivalence.

The [photo job](../04-bench/auto-holdout/pocket/README.md#which-pixel-counts-are-valid) now has all four refactors proved in both directions, with all eight archived queries replayed and none of the other 22 comparisons accepted as equivalent. These programs motivated the changes. Keep the first scores beside them.
