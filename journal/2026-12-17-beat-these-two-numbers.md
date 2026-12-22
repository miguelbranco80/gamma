# Can you beat these two numbers?

17 December 2026

An operator needs two fades. A print teacher needs two table sizes.
It is easier to read “closest total, then most even, then prefer the
first” than a sequence of nested minima and divisions. A useful
explanation must also say which limits apply.

The [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/split-proof.mjs) introduces two
arbitrary integers. Could they satisfy the limits and improve on the
actual result? The final event query rejects an infeasible answer or
any better competitor. The [independent replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/split-replay.mjs)
finds the best feasible total, then clips the preferred first amount
to the interval allowed by the second. On all 10,829 workshop inputs
that calculation agrees with enumeration for the original, the reversed
tie and the spare-kit policy.

The [first try](2026-12-17-the-spare-kit.md) taught us to preserve
conditional capacities and look at the other output when identifying
the target. An independent query checks the signed remainder. With two
interchangeable limits and no clue which to call the target, the
[control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/split.test.mjs) leaves the question open.

Sixteen of seventeen radio programs and seven of eight workshop
programs have an allocation proof. Each application has one case
where an amount can exceed a proposed limit and another where the
arithmetic split holds but the reported difference can disagree.
A wrong source for a limit can also lead to a different, perfectly
true theorem. The printed bounds are part of the result.
