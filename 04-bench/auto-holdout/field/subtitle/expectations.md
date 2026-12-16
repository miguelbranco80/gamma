# Caption desk

A producer selects the English and French caption files for a podcast cut.
The feed update needs both files. The first spoken word is our common sync point.
The catalog supplies its position in each file, in whole milliseconds from
0 to 86,400,000. IDs are opaque, case-sensitive strings.

## What the producer can observe

1. Selecting the same file twice puts the job on hold without contacting anyone.
   Otherwise show `checking` and request both cues concurrently for this cut,
   with an eight-second timeout per catalog read. Neither answer alone suffices.
   Keep the first good answer while the other read is outstanding.
2. Both replies must name the requested cut and the file for that specific read.
   A mismatch, missing file, or failed read puts the job on hold immediately.
   A later good reply cannot rescue it. A worker may repeat an abandoned read.
3. Shift French by **English cue minus French cue**. Hold a job needing more
   than 120 ms in either direction. Both endpoints are allowed. Send one feed
   update in English, French order with the signed shift and the original cut.
   Report `queued` while waiting for the update.
4. The window for deciding **and starting** the update is 12 seconds from
   creation. Equality is too late. Either a late answer or a due alarm puts
   an unfinished check on hold. Pumping a queued update too late must have
   the same outcome without calling the feed. An update already started can
   succeed later.
5. The producer can withdraw while checking, including after one good result.
   Show `withdrawn` and never update the feed. Once queued, a withdrawal has
   no effect. The clock restriction applies to publication. A withdrawal
   delivered before the alarm while still checking wins.
6. Show `live ` followed by the exact receipt only on confirmation from the
   feed. An explicit refusal means `held`. A four-second write timeout or
   lost answer means `audit`. Never submit a second update. All holds show
   `held`. Terminal answers stay put.

## Examples

With English at 1,630 and French at 1,700, send −70 in either completion order.
With English at 1,820 send +120. At 1,821 hold the job. A French response
carrying the English file is invalid even if both cues are 1,700. Decisions
at 11,999 ms may queue the update. First dispatch at 12,000 ms must skip it.
A lost answer after the feed committed still calls for an audit.

These expectations assume a monotonic clock, one recovery owner and a
trustworthy catalog measurement. The desk checks identity and alignment.
It cannot independently measure speech or undo an already started update.
