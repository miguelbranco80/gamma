# One decision made both choices

18 December 2026

A caller asks to open one door. The program chooses a request and records a flag. A rule requires the answer to name the door in the request. Giving the solver one possible request and one possible flag still allows it to combine two different launches.

The [new check](../compiler/bin/model/request-alternatives.mjs) keeps both values under the same choice in the proof. It uses the checked assignments on each exit. Every exit must issue one request and enter the same waiting state. A later decision that could keep the state, reenter it or send a replacement prevents the argument. Reclaiming the same read leaves its body unchanged.

I reran [the matrix](../04-bench/automatic/witness-replay/permit-matrix.mjs). Of 576 independent histories, 288 were denied, 256 ended locked and 32 opened. Gamma replayed all fourteen programs with a real opening and excluded all ten with none. The two remaining inconclusive cases from the previous pass now have proofs. The finite runs check those classifications. The exclusion itself comes from induction.

The [controls](../04-bench/automatic/witness-replay/required.test.mjs) keep a mutable flag unresolved and exercise a later writer, a second claim and a damaged proof. Tracking an arbitrary live request through several updates is still open.
