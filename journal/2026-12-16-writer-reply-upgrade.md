# The caller still waiting after a Writer upgrade

16 December 2026

The remaining restriction was on `Repository.find::Known`. A generated task and its Writer have to agree on a real assignment before a receipt can matter. We now run the previous publish task to its wait and let SQLite choose the assignment. We reopen copies with the previous and revised Writers.

The previous one accepted the simulated receipt, completed and resumed the caller to Returned. With the restored rule it refused the same reply. Its request stayed Dispatched, the Writer stayed in Looking and the caller stayed in Committing. [The tests](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/writer.test.mjs) remove the caller, give it a stricter rule, drop a second subject and keep using the wrong subject after a queue advance. Distinct ticket IDs did not always give distinct values. Trying different subjects early exposed the stale one. Existing rules on the original reply also stay active.

The [survey](../04-bench/automatic/upgrade-guards/README.md#what-if-the-old-command-came-from-a-writer) now accounts for all 28 restrictions. We ruled out refusal on 24 request routes. The four reply changes each have a pending and a claimed example. The partner stays on the previous release, and the simulated local verifier only accepts an exact relay for a matching request. This tests a possible interaction. It cannot establish what the service would actually send, or the result if both partners change together.
