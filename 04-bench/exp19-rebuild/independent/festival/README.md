# FestivalCue

The [program](app.gamma) asks a cinema booth to verify the booked cut. Independent picture and caption checks get 45 seconds from the booking reply. The absolute dispatch cutoff still applies. A timeout or interrupted cue triggers a lookup. A missing answer may race a delivery. The operator resolves the uncertainty. The [contract](app.spec.gamma) concerns one instance and relies on the booth to report honestly.

After [setup](../README.md#setup), run from the repository root

```sh
app=04-bench/exp19-rebuild/independent/festival
compiler/bin/gamma test "$app/app.test.gamma"
compiler/bin/gamma ci "$app/app.gamma" --monotone-time \
  --require model/termination --require peak/Booth.cue/1 --require issue/Booth.cue/before
```

The [23 tests](app.test.gamma) passed 106 assertions over 24 orders. With nondecreasing time, the rerun met 25 requirements and reproduced the archive. The model visited 201 states. The agent also checked one call and settlement with Lean. No check here establishes what actually played in the cinema.

Run `compiler/bin/gamma ci "$app/app.gamma"` without the clock restriction. This must exit 1. A 178-state model found a progress counterexample while both inspections waited. Clock advance and regression can repeat. The agent's crash sampler reached the booking read but missed the cue itself. The scripted interruption covers that case in the test runner.

The [entry timer control](entry-timer/README.md) retains the original design and its open clock condition. Booking adds a dependency and moves the start of the timer. Treat the two designs as different workflows.

Accepting any passing caption report left `check/approvals` open. The stale-caption example issued the cue for the wrong cut. Accepting a report at the precise cutoff refuted the strict deadline rule at 1 ms. The independent example reproduced the error at 30 seconds.

The author used JSON to identify the specific conditional alarm. The pending-command matcher checks arguments. It cannot read scheduling metadata. The [deadline tests](app.test.gamma) exercise dispatch on each side of the cutoff.
