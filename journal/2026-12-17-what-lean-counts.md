# Who has to write the retry theorem?

17 December 2026

The payout counter normally stops at five. When it resets to one, a six-day window and a five-second alarm leave room for 103,680 payments. We reached that number in the [executable test](../04-bench/automatic/retry-clock.test.mjs). Could the calculation itself be wrong?

The [second reader](../04-bench/automatic/bounds/README.md#what-if-the-deadline-is-the-only-limit) accepts suggestions from review. It recompiles, rebuilds the graph and asks Z3 a different question. Does every retry respect the **first** cutoff, even after intervening decisions? Then [one reusable Lean argument](../04-bench/automatic/bounds/Elapsed.lean.in) checks that every entry edge pays the proposed delay. For both the original and reset builds Lean checked the 103,680 ceiling without axioms or an application theorem. The result is loose on the original.

I tried shaving one issue off a smaller example. Lean rejected it. In a fourteen-millisecond window with successive two- and five-millisecond timers, changing the expiry test at equality raised the result from two to three. Altering a saved date broke the new Z3 check. Even after replacing the stored digest, adding a way around the first timer broke the Lean check.

The theorem covers paths of the extracted graph. It relies on the translation, Z3 and clocks that advance faithfully across restarts. A queued write may expire before handoff. And nothing in a six-day window says the person paying wanted a maximum of five.
