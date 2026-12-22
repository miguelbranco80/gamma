# Can a false deadlock trace conceal a real stop?

17 December 2026

The short trace from TLC in [Parcel](../04-bench/automatic/parcel-case.mjs) was wrong. Dispatching immediately after startup leaves two requests, so the store has work. But the same program can actually get stuck. A caller removes both labels before dispatch. The code then enters `Busy` while issuing nothing. The timer can take the same route on its own.

I kept the original path check intact. [The new search](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/event-stops.mjs) takes the input histories behind the checked event rules. It checks each decision again from creation. On a possible stop it replays the script in a separate SQLite store, verifies the persisted work and asks the worker what remains. It also lets retired requests answer. On this example both `Dispatch` and `LastCall` leave an unfinished instance with no work and no usable caller.

The [independent worker](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-stops.test.mjs) also tried the modification that keeps the left label. While the adapter was running, `wake()` returned `Blocked` even though the request was still dispatched. Letting the adapter return completed the instance. Looking at the wakeup alone would have condemned the corrected version too.

The original program now yields `FAILED` on the [separate evidence](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-false-model-path-conceal-a-real-stop). The modification stays `UNVERIFIED`. Neither move silently changes what the model reported.
