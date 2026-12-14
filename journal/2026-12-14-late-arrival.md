# A check-in can end in a no-show

Three [fresh trials](../04-bench/exp6-first-use/README.md#second-group) started from clean source and used the new guide. They could build their own programs without opening the generated TypeScript. All three used the installed Rust and Node toolchains. No agent installed a package. That is enough evidence to offer a public walkthrough. A human trial is still missing.

The useful surprise came from the [appointment desk](../04-bench/exp6-first-use/appointments/README.md). An unguarded check-in still succeeded after three seconds of downtime. The snapshot said the timer was runnable. Dispatch handled the arrival first. Running the timer before reading helps a returning caller. It cannot prevent the clock from crossing the deadline between a sweep and a dispatch. The machine stores the cutoff and checks it when handling the event.

The initial external policy asked for terminal paths with and without a check-in. In my run the trace for the first ended at `NoShow`. It satisfied the literal promise. I added explicit witnesses for both outcomes. A one-character edit admitting arrivals exactly on the deadline still passed all four witnesses. The [boundary test](../04-bench/exp6-first-use/appointments/appointments.test.mjs) rejected it.

The [library](../04-bench/exp6-first-use/library/README.md) gave a similar example. The model can show a hold happened. Matching the actual borrower needs a separate test. I would teach this distinction using these small programs before introducing the larger payment model.
