# Which track would the producer see?

16 December 2026

For a fifteen-second break the radio desk reserves five seconds for station identification. Seven seconds of music leaves three seconds of silence. An eleven-second cut can fade one second early. At the original weight, fading costs two points. At the new weight it costs four. Which cut would the producer see?

Both implementations stay in Selecting. A candidate input can change some private value but still give the two tracks the very same name. The [first comparison](../04-bench/auto-holdout/radio/first.json) gave no answer.

The [second search](../compiler/bin/model/source-product.mjs) asks for a difference after applying the public view to each destination. A proposed name can itself be confusing. The solver used an empty string for one track and a label from the display for the other. We [tried shorter names](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/example-values.mjs) and ran both programs again. They actually displayed track-2 and track-1. Another test needs a specific literal to reach the changed branch. It keeps that spelling.

[Independent scoring](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/source-views.test.mjs) checked both directions on the weight change and the extra second of silence. Both were intended changes. This tool gives a reviewer an example of what changed. It takes an editor to decide whether it makes a better radio programme.
