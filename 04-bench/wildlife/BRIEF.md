# Which crossings get a photograph?

A wildlife survey has a beam at each end of an underpass. Open one episode
for one station. A beam report identifies the station, the west or east beam
and the signal strength in instrument units. The desk processes reports in
arrival order, including reports with identical timestamps.

* Wait for the first report at this station with strength at least 60.
  Its arrival starts both clocks. Keep this first reading even if a stronger
  one follows. Reports from other stations never count.
* A reading of at least 60 from the opposite end in the first four seconds
  confirms a crossing. Queue three frames and label them with the direction
  of travel, toward the second beam. At exactly four seconds it is too late.
* If the alarm runs without a confirmed crossing, a first reading of at
  least 90 still warrants one frame with direction “unknown”. We want
  evidence of animals that turn around. Weaker single readings waste film.
  The alarm is due four seconds after the first reading and may run late.
  Later reports cannot postpone it or improve the first reading.
* The camera must start strictly before six seconds from the first reading.
  This includes any time spent waiting for the worker. A late alarm or an
  expired command means “missed”. A timely start may finish later.
* The surveyor can stop an episode until a command is queued, even if the
  alarm is overdue. Once queued, the decision stands. Ignore further input.
* Show “waiting”, “tracking” and “queued” as work progresses. Finish as
  “stopped”, “missed”, “full” if the camera has no space, or “saved”
  followed by a space and the camera receipt. If the answer is lost, show “inspect”.
  Never try a second exposure. A restart must preserve these decisions.

Each exposure on the camera roll must carry the original episode and station
identifiers, direction and frame count. The host supplies a monotonic clock
in milliseconds and a single worker for each episode. No first report means
the desk can wait indefinitely.
