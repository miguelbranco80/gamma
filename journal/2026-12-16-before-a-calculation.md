# The divisor has to be safe before choosing a branch

16 December 2026

One of the nicest answers from source induction was also a reason to worry. The retry bound applies after any number of **successful** decisions. Would it still hold if the next decision crashed? Yes. A bound on the number of requests can survive a program that never queues the next one.

The [new question](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-this-expression-fail) starts earlier. A saved number is positive on entry. The caller is allowed to send any integer. Which expressions can use those values safely? Prior branch decisions can help. A check written after the division cannot. The [tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/evaluations.test.mjs) also include a discarded result, a short-circuit condition and an overflow followed by a subtraction that would have cancelled it.

On the 22 programs without owner checks I got 212 direct proofs, 14 more with clock margins, three open and 15 unsupported. These count selected checks per event and branch, including repeated lines. A valid timestamp near the integer limit really can leave too little room to set a timer. The scheduler retry counter is a different case. A permitted value in a state description need never arise on a real run.

That is where [concrete input generation](../02-studies/automatic-verification.md#can-a-calculation-actually-fail) earns its keep. A failed proof is a question. Reaching that failure from a valid start would be an answer.
