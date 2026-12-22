# Which reading wins?

16 December 2026

The [timing trial](../04-bench/automatic/timing/README.md#what-does-the-comparison-choose) produced an awkward success. Swapping the arrival order preserved the answer even in the program which consistently awarded the race to the slower runner. That was exactly the question we had asked.

What more could we show without telling the compiler anything about winning? Split the same executions by comparing the two reply values. Try the simplest description of the resulting state. For each candidate ask if either arrival order can do something else. Keep a proof only after seeing both orders actually commit in fresh stores. Include an example of what a caller saw, separate from the state theorem.

The reverse edit now says that when A is smaller, Second wins with A minus B. The margin is negative. In another edit every winning tag is correct. A margin of one looks fine for 1 and 2 but the same subtraction fails for 1 and 60,001. Both executions give zero. Even the claim about the field needs its own check.

The [new controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/reply-outcomes.test.mjs) include stock counts and a changed outbox row. A human still decides what winning means. Reading three short rules seems a better starting point than asking them to invent an invariant before they see how this code behaves.
