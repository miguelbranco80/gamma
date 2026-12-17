# The tint bench

I run a paint shop. Before a batch leaves the bench we check a dried paint chip under daylight and shop lighting. We track one batch per ticket. Batch and chip codes are nonempty, case-sensitive strings. Each order sets a tolerance from 1 through 300. All colour differences are nonnegative whole hundredths of a unit.

The board shows the stage, chip code and worst difference. Start at **Ready** with neither value. Scanning a chip starts **Measuring** and clears any previous result. Ask the meter for the batch and chip, with a five-second timeout. Keep that chip on the board and ignore extra scans and early releases during the read.

Use a calibrated reading only when both codes match. Take the larger difference across the two lights. A result at or below tolerance goes to **Sign off**. A larger one goes to **Retint**. Show the chip and result in either case, including a genuine zero. For a missing, timed-out, uncalibrated or mismatched reading show **Try again** with the requested chip and no result. A new scan can start from **Ready**, **Retint** or **Try again**.

Only a release naming the chip awaiting sign-off can move the batch to **Released**. Keep its chip and result. Ignore other releases and scans at sign-off. Staff may discard any unfinished batch, clearing both fields. **Discarded** and **Released** are final. A discarded job must never start a queued meter read or change on a late answer.

Recover the board and queued work after reopening. Replaying an input under its original event ID must have no second effect. Reject malformed inputs. A malformed meter answer must leave the read recoverable without publishing a result.
