# One read can lead to three

16 December 2026

A lookup returns a list of things to fetch. The first call is single. The next three can run together. SQLite queued them, but the generated model rejected its own state. We sized the slots for each operation before visiting the handlers that issue those later requests.

The [exporter](../compiler/src/codegen_tla.rs) now collects every path before allocating slots or deciding which operations qualify for counting. That matters in both directions. An interchangeable batch of reads needs enough slots. A later batch of writes, or reads mixed with a replacement on `stay`, must stop export when the model cannot represent them.

I checked twelve combinations with one to three initial reads and one to four later ones. Six broke previously. All twelve now give the expected peak and total. All 22 existing example models kept the same text and configuration. The [controls](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/later-batches.test.mjs) settle requests out of order in SQLite, remove a slot from the saved model, tighten a bound from four to three and replay a deferred timer that queues two reads. Counting how many remain still doesn't identify which one replied. For distinct roles, the program can name the lanes.
