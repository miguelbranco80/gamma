# Which file did the catalogue get?

18 December 2026

I changed one argument in [Captions](../04-bench/auto-holdout/field/subtitle/app.gamma). The French lookup gets the English file. The review could already show a request for “input-1” followed by a reply for “input-0”. As a reader I still had to reconstruct what those samples meant.

[Follow one arbitrary request](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/request-echoes.mjs) and ask what has to be true at each source exit. We can now say the file sent equals `start.english`. The reply that queues the work has to equal `start.french`. Those values must differ here. Adding an actual rule that requires the catalogue to echo its argument makes this exit impossible. In Pickup, a similar error can disappear when two names happen to hold the same text.

The hard part was a second call to the same operation. After one answer a request can still be live. An early experiment that required three attempts to leave one alive got past our tests. There was no useful upper bound. We now try a bound that adds the saved count to the outstanding attempts, then check it at every step. An unreliable application count can defeat that conjecture.

The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/request-echoes.test.mjs) caught all twelve trial changes, including that extra attempt. The short report uses the names only when it already has an actual example and every relevant exit agrees. The service's intentions remain a separate question.
