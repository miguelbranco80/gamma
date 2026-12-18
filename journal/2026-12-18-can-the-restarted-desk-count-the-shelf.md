# Can the restarted desk count the shelf?

18 December 2026

We checked the [headset desk](../04-bench/automatic/headsets/README.md) against an independent calculation on 110 fresh stores and 505 clean reopens. Four of ten programs had proved equations. All 93 observed waits and 78 changes in those four agreed with the corresponding calculation, even though two programs used quantities the desk did not intend. Two dishonest adapter controls also satisfied the equations.

The next [test](../04-bench/automatic/headsets/handoff.test.mjs) asks a narrower question about what the desk can know. A customer asks for six headsets and closes the account. In one process, exit just before a simulated locker moves two. In the other, commit that movement to the locker’s own SQLite file, then exit before returning anything. Neither owner closes the desk database cleanly.

All seven desk tables agree between those cases. The new owner recovers the outstanding call, enters `Audit` and sends nothing. Compare every desk table again. Still identical. The independent rack holds ten in one trial and eight in the other.

We observed the same ambiguity with a timeout at the deadline, and with an adapter claiming two whether it moved them or not. More reasoning about the desk alone cannot distinguish identical data. An independent read works here because the action has finished. A late delivery needs its own protocol.
