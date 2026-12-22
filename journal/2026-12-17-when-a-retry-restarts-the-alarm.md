# Every response arrives on time. Why does the alarm never ring?

17 December 2026

An alarm set for 30 seconds was still waiting after 102 seconds of retries. Our original check for callers resetting the deadline found the alarm fixed. That result held for callers. Replies could do it on their own.

We added an alarm to [file publication](../04-bench/exp6-first-use/files/main.gamma). With an unavailable response followed by `enter Checking`, 81 calls created 82 alarm generations. The final due date was 132,521 ms. A `stay` kept the original deadline and stopped at 30,000 ms. We closed and reopened SQLite before each attempt.

Another version returned through a second state. A write timed out, lookup returned absent, and the application published again. All saved values and the next request matched. The [checker](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/timer-rearm.mjs) derives an allowed delay of 5,000 to 9,999 ms per turn. It checks for clock reads and use of allocation IDs. It also asks an ordinary worker to reproduce the second turn. Changing just the third stored alarm makes confirmation fail.

The [matrix](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/timer-rearm-matrix.mjs) found agreement on 120 timing combinations. We already had single observed delays for the 76 positive examples. The advance is explaining why the same answers can do it again. The result depends on timing, absence of other inputs, successful commits and room on counters.
