# Gull FM · excerpt desk

A producer submits a reel, a cue ID and a half-open interval of whole seconds
for one radio break. The out point must follow the in point. Leave two seconds
of the break for the station ID. An exact fit is fine. All time inputs are
between 0 and 86,400 seconds. The desk supplies trusted staff IDs.

Show **Doesn't fit** immediately for a bad cut. Otherwise show **Needs a DJ**.
A DJ other than the producer can clear a studio cut. A live recording needs
two distinct DJs, neither the producer. Show **Needs another DJ** after the
first signs. Only the producer can withdraw, including between signatures.
Show **Withdrawn** if they do. Once cleared, ignore further staff actions.

Show **Sending** while adding the cue to playout. Send the cue ID, reel,
start and actual playing length, excluding the station ID. Playout atomically
inserts once per cue ID. An identical order succeeds again. A different
order for that ID leaves the original untouched and means **Cue taken**.

An acknowledgement can go missing even after insertion. Show **Checking**
and read the same cue, even after restarting. Repeat a timed-out read. If
the cue is absent, send the same order again. An earlier insert can still
race that retry. Show **Queued** only on success or an exact match in playout.
Treat any other cut found there as **Cue taken**. Finished answers stick.
