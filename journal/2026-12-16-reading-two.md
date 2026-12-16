# Does it matter which count we post?

16 December 2026

Two scanners report a quantity. Most edits that substitute the second value for the first need attention. In [the warehouse exercise](../04-bench/auto-holdout/fresh/warehouse/app.gamma), the program sends a disputed count for review before contacting inventory. If it gets as far as the post, the two quantities and the relevant bin already agree.

The first comparison could see that the command's origin changed. It could not establish that the quantity stayed the same. We now ask [a smaller question](../compiler/src/refine/scalar/reactions.rs) at each changed expression. Can either expression fail or the values differ when the preceding tests and bindings permit reaching this point? A proof over the entire input space would reject the scanner rewrite. Comparing a few successful counts would also miss many changes in behavior.

The [tests](../scripts/refine-reactions.test.mjs) include a branch reversal, a new helper, arithmetic near the integer limits, shadowing and a changed guard. One detail matters for the report. If a test itself differs, a solver assignment can make every compared expression on the old path safe while the candidate takes another path and divides by zero. We now say which side supplied the path. A changed outcome still needs a replay.

Both directions of all five submitted rewrites proved. None of the eighteen non-equivalent edits qualified.
