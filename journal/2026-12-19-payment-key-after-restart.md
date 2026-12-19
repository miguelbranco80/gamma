# Which payment survived the restart?

19 December 2026

I gave the bank example a temporary third version. The states, handlers and imports were unchanged. In one migration I replaced the saved key in `Paying`. In another I extended the cutoff in `RetryWait` by a millisecond.

Fresh decisions agreed both times. The frame proof stayed open on these computed migrations with imports. I wanted a concrete reason for a reviewer to care.

With the original bank call already dispatched, the first worker round after a crash reported uncertainty and issued a lookup. It was attempt four. With `lookup_target` present the contract stopped the changed lookup. Removing the entire contract from both builds still exposed `payload.key` in the comparison. The new deadline was harder to see. The idle worker agreed with the old build. Five seconds later the alarm fired and the next payout carried a different `safe_until_ms`.

These are [real store runs with simulated services](../04-bench/automatic/core-upgrade-standalone.test.mjs). The clean version matched 32 continuations and 89 worker starts. A continuation can end at reopening if the run has no more inputs. The gate requires at least one with work left. A separate check on two parcel scales exercised the other recovery rule. Both interrupted reads returned to their adapters with the original attempt IDs at generation two.

The earlier code supplies the examples. A [broken earlier replay](../04-bench/automatic/core-checkpoints.test.mjs) leaves that comparison open. More work remains to cover queued approvals and the last allowed retry.
