# Negative control for entry timers

[The first design](app.gamma) schedules a 45-second alarm as soon as an instance starts. Keep the [original checks](app.spec.gamma) and [examples](app.test.gamma) here to reproduce an open requirement.

After [setup](../../README.md#setup), run from the repository root

```sh
app=04-bench/exp19-rebuild/independent/festival/entry-timer
compiler/bin/gamma test "$app/app.test.gamma"
compiler/bin/gamma ci "$app/app.gamma" --monotone-time \
  --require model/termination --require peak/Booth.cue/1
```

The first command passed 70 assertions over 16 orders. The second must exit 1. The 188-state model checked progress, but the alarm calculation needs 45,000 ms of space before the largest representable clock. Starting later could overflow. The [booking design](../README.md) changes when this interval starts and checks the margin before entering the timed state.
