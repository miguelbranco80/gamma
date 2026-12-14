# A reply type cannot promise delivery

I removed the sole `assumes` clause in the [small drain example](../04-bench/exp2-payout/tests/fixtures/drain.gamma). At `74138fb` the model still proved conditional progress in six states and listed no declared assumption. Its fairness list gave the game away. The exporter treated a reply marked `closes` as a reply that eventually arrives.

Those are separate decisions. The declaration authorizes releasing the job when a valid reply arrives. A network can return a hundred timeouts, all correctly typed. With the corrected exporter the drain model has eight states. Both the program with the prose assumption and the program without it have a cycle of repeated timeouts. Adding `fair Compliance.cancel::Drained` makes the progress claim hold over those same eight states. The assumption is now visible in the program, report and CI summary.

The scheduler needed one such commitment. Parallel payout needed two. [The cancellation experiment](../04-bench/rounds.test.mjs) removes each in turn. TLC finds a progress violation even with the other one still present. I drove the compiled service in SQLite with one confirmed job and 100 inconclusive replies for the other. Every retry targeted the same unresolved job on a fresh attempt. The instance remained in Draining until the confirmation arrived. Reversing the jobs gave the same behavior.

A stronger assumption can make a broken protocol look better. [CI](../scripts/evidence.mjs) checks the list of explicit fairness declarations independently. Review the service commitment whenever it changes. The model cannot attest to the recipient.
