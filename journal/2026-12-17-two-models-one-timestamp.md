# Why did only one TLC experiment start?

17 December 2026

Running the two Rust tests that use TLC together produced
`AlreadyExists`. One experiment stopped before it could exercise its
mutations. Both passed when run separately, as they are in the
repository verification script.

The [workspace constructor](../compiler/src/verify/tlc.rs) formed a
directory name from the process ID and the current time, converted
to nanoseconds. That conversion says nothing about how soon a second
clock read will produce a different value. Parallel tests share a
process. They can also see exactly the same time.

Each creation now takes a separate sequence number from an atomic
counter. The directory still requires exclusive creation. Each
workspace removes only its own files. The regression deliberately
passes the same timestamp twice, writes two different models with
the same filename and drops one workspace before rereading the other.

With `TLC_JAR` set I ran
`cargo test --manifest-path compiler/Cargo.toml -- --include-ignored --test-threads 6`.
All 89 tests passed, including both model checks. The model, its
properties and the criteria for accepting TLC output are unchanged.
