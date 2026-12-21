# A good build fails first

21 December 2026

The [build author](../04-bench/exp16-transfer/build/README.md) asked whether packaging waits for both pipelines. In the ordinary model the answer was no. One code reply led straight to packaging. At that point the executable has completed zero asset stages. Their required depth is at least one. SQLite could not replay the trace.

The verifier checked the same first failure on every edit. In one version cancellation during packaging left the assembly request live. In another the first retry failed to consume the retry allowance. Both are real problems. The [independent scenarios](../04-bench/exp16-transfer/build/oracle.mjs) observed the extra calls.

I [reran the ordinary checker](../04-bench/exp16-transfer/alone.mjs) with each of the author's five claims in its own file. No term changed. The two requirements now passed on the original model and failed independently on the corresponding edits. The model counterexamples still lacked a successful automatic replay.

The core refused the temporal check for a separate reason. It could establish correspondence for nine of twelve branching handlers on the original source. The original full-policy run also left two claims unresolved.

This changed my assessment of the value of further inference. Here the owner already wrote the right requirements. Independently reporting each answer would have recovered information even before improving a solver. A release should still stop on an open requirement.
