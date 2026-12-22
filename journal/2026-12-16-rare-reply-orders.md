# What happens if the other reply arrives first?

16 December 2026

Two edits of the [race timer](../04-bench/automatic/timing/README.md) survived 32 pairs of sample readings. One needed an exact sixty-second gap. The other also needed the sum of the readings to be just right. An earlier version of the program made them easy to catch. Could we ask about reply order in the first version someone sees?

The [new comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/order-formula.mjs) connects one start to two orders of exactly the same replies. Each answer stays with its issuing attempt. Inputs from the solver must still survive the generated code, both adapters and two SQLite runs. At 100 and 60,100 milliseconds the second edit returned a margin of 60,000 in one order and zero in the other. Changing the sum constraint by two moved the example to 101 and 60,101.

An equality result requires more. Both ordinary replies have to commit at one instant, with no intervention. We check the full terminal payload and exclude unmodeled effects. The [independent driver](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/order-replies.test.mjs) also changes saved and dispatched requests to make sure they cannot support the comparison.

Across thirteen variants, eight allowed the proof, three exhibited different results and two stayed open. The version that consistently chooses the slower runner also passed. The proof says the two orders agree. The rule for choosing a winner is a different question.
