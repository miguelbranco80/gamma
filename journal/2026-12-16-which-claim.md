# Did the adapter even see that request?

16 December 2026

One test changed the timeout on an earlier request that carried a plain acknowledgment. The second request was still perfectly formed. Looking at the final answer alone let us publish a misleading example. We need the whole history to be consistent, including the handoffs that allowed the instance to reach this point.

In the [two-read test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/bound-replay.test.mjs) we changed a sibling’s instance ID instead. That change never reached the adapter. The runner looked up the claim, found it inactive, and skipped it. Four commands still appeared in storage. A test that checks only adapter calls could miss the change even when it examines every such call.

The [scripted runner](../compiler/bin/model/scripted-run.mjs) now records a separate copy of each claim group before checking which attempts are active. In the [comparison](../compiler/bin/model/replay-commands.mjs) all rows must match the generated decisions, each first claim must match its row, and every adapter call must match its command. A claimed attempt can be retired before handoff. These checks apply to the single-boot replay. The restart verifier handles later generations separately.
