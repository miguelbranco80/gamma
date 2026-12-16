# Can one word supply both halves?

16 December 2026

When the model picked `x + "@" + x == "x@y"` we used to try several inputs and give up. This time we asked what is necessary for the program to take the branch. The same word has to occur on each side. Changing the second `x` to `y` gives us a real answer.

The [source check](../compiler/src/refine/scalar/induction/words.rs) models that necessary condition with sequences of UTF-16 units. Keep the two occurrences together even inside a Boolean helper. Forget the shared choice when a different event supplies its own input. Large expressions and unrecognized pieces can still leave both answers open.

In a separate sweep of direct tests and Boolean locals, 768 variants gave 30,304 SQLite decisions. The old check excluded zero of the 424 impossible result labels. This check excluded all 424 and none of the results we observed. All 96 solver certificates checked again. In 192 comparisons the ordinary projections were unchanged. The [smaller regression](../04-bench/automatic/witness-results.test.mjs) includes splits inside an emoji.

The model can still propose the branch. On the example above the invariant report kept `E0807` and said every matching endpoint was excluded by the source. A requested positive witness for an impossible answer instead gets `E0827`. Returning the enum from an opaque helper remains a separate limit of the exporter.
