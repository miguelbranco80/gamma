# A green restart can write twice

For the first [Pi restart](../04-bench/exp7-pi/README.md) the host ran a short loop over wake and pump. I wanted the generated client itself to own recovery. The [new test](../04-bench/exp7-pi/driver/restart.mjs) leaves the parent process with only the job of starting a worker and checking what survived. Each worker calls start, never pump.

I killed a worker at ten points along the normal path. Then I tried each reachable pair of cuts, including recovery actions, and two histories with repeated interruptions inside the lookup. A reboot advances a controlled clock. A second database records every call and every actual write. There is no suppression of duplicates. Together with the uninterrupted case, 32 histories finished with one record. The remaining 17 stopped for review without one. The blind retry edit still finished with two.

I also ran [24 release orders](../04-bench/exp7-pi/driver/probe.mjs) across a short lease with an alarm and three replies. Holding a slow answer open never prevented the other two from finishing first. These are finite schedules with a single recovery owner. They give us repeatable examples to compare against a shared scheduler model.
