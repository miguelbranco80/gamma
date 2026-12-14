# A shared copy of the standard library

The [hosted run for 1334fbf](https://github.com/miguelbranco80/gamma/actions/runs/49285479427) reported `E0808` instead of `E0814` when every valid payment was refused. Both yield an unsuccessful verdict. Only the latter establishes the absence of a required path. The original test deleted its working directory and printed just the two diagnostic codes.

Six serial local repetitions with the pinned JAR found both required paths unreachable. Inspecting the logs showed that independent processes parsed the same temporary `FiniteSets.tla`. In TLC 2.19 the standard library loader writes the modules at fixed names under `java.io.tmpdir` and deletes them on exit.

I repeated `PayoutFlow.Reach_can_issue_payment.cfg` in eight groups of four concurrent JVMs. Each had a private working directory, one worker, fingerprint 0, seed 1 and a 192 MiB heap. With a shared Java temporary directory, 31 of 32 searches completed. The remaining process hit a null string while parsing `FiniteSets.tla`. With a private temporary directory per process, all 32 finished with 69 states each.

[The Rust runner](../compiler/src/verify/tlc.rs) and [the JavaScript runner](../compiler/tlc.mjs) now isolate extraction. The [refusal test](../04-bench/policy.test.mjs) checks both missing paths and CI retains both logs. The race is reproducible. The original hosted failure lacks the evidence needed for a conclusive attribution.
