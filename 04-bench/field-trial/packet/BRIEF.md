# Two observers at a roost

Our volunteer group runs paired bird counts. Open one census for a survey code, species and maximum allowed gap. The field app supplies authenticated observer names. Compare names and species exactly. Counts and the gap are whole numbers from zero through 100,000.

Start Open. Ignore counts of other species. The first relevant count moves us to Waiting. While waiting, a correction from that observer replaces their reading. Stop closes an Open or Waiting census as Closed. A different observer completes the pair. If the counts differ by more than the allowed gap, finish as Disputed without contacting the atlas.

Otherwise submit one entry to the atlas with the survey code, species, both names in reporting order and the lower count. Show Sending. Ignore further counts and Stop once the pair is complete. An explicit refusal ends as Declined. After a timeout or interrupted write, show Checking and look up the survey and species. Never resubmit. Allow five seconds per atlas request.

Publish only when the atlas confirms our exact entry with a nonempty accession, either directly or by lookup. Show Published. A mismatched or incomplete confirmation, missing entry or lookup timeout ends as Unconfirmed.

Show the provisional count while Waiting and the submitted count while Sending, Checking or Published. Show no count at other stages. Display the accession only when Published, otherwise an empty string. Finished results stay final.
