# What can a reviewer see at the paint shop?

A shop can release the paint when the worse of two readings meets the tolerance. A difference of 42 passes with a tolerance of 42. A program using `<` would send the same batch for retinting. The short review at `2aff719` gave the same text for that mistake and six edits that agreed with every example.

## First reading at 2aff719

A new author worked from the public docs. The [trial](README.md) fixed the [shop's requirements](BRIEF.md), implementation, expected results, edits and two host controls before capture. The author withheld them from the reviewer. We ran Gamma on anonymous sources with no external policy or access to the brief. We saved the results and two new AI readers' votes before opening the key. Both readers saw the brief and then only the 20 single-file reports in filename order. They could use similarities between reports. This measures two readings of one new application, with no data about human review time.

| Evidence | 13 edits that broke an example | 7 matching edits |
| --- | --- | --- |
| One file | 13 analyzed | 7 analyzed |
| Each reader | 7 violations, 6 unknown | 7 unknown |
| With recovery | 13 analyzed | 7 analyzed |
| With the original | 11 changed, 2 incompatible | 4 preserved, 2 unverified, 1 review |

Both readers identified four mismatches between the requested and accepted codes, calibration ignored, one light ignored and a release saved for later. The last case can release the batch without a fresh signature after measurement. Neither reader marked any edit as meeting the entire brief.

There were nine distinct single-file reports. Six departures and six matching edits shared one report. No consistent classification of that text alone can find another departure without also flagging a matching edit. Recovery made ten distinct reports. Ignoring `Discard` in `Measuring` left the shared group. Five departures remained with the same six matching edits. No reader saw recovery output.

| Missed edit | What would have distinguished it at this revision? |
| --- | --- |
| `26e903a7429a` | The checked reply table already has the exact test of the larger reading against the tolerance. |
| `74233fb2e841` | The checked release table compares the supplied chip to the batch instead of the saved chip. |
| `95c7519bf715` | A scan from `Retint` gives the meter one second. Two other states give it five. |
| `9609ffcbbdd7` | The machine keeps the result when releasing, but the board shows no value. |
| `bfa83a573c71` | Every unfinished stage needs its own disposition for discard. |
| `fc355028c556` | A launch with tolerance 300 fails validation. |

The comparison is useful even without an owner policy. For discard it reports a lost handler and replays a queued read that survived. For the endpoint it reports a changed input declaration. It cannot tell us that the shop needs 300. Of the matching edits, reversing the test for retint and copying the confirmed chip from the reply both remained unverified. Reentering `SignOff` instead of staying changed the internal entry marker.

## Reproduce

From the checkout root use Node 24, the release compiler, the [review prerequisites](../../compiler/README.md) and Python 3. Run the [examples](run.mjs) and check the [archived reports and votes](2aff719.json).

```sh
node 04-bench/tint/run.mjs .
python3 -B 04-bench/tint/review.py
```

[The script](review.py) checks the original file manifests, rebuilds the program variants and checks their hashes against the observations. The [shared scorer](../reading.py) reassembles byte-identical anonymous output and checks the frozen digests, statuses and votes. To measure another compiler revision without carrying over any votes, run

```sh
dir=$(mktemp -d)
for mode in brief pair recover
do
  python3 -B 04-bench/tint/review.py "$mode" "$dir/$mode"
done
python3 -B 04-bench/tint/review.py "$dir/brief" "$dir/pair" "$dir/recover"
```

For a repeat, show each new reader only `$dir/brief/packet`. Ask them to mark each filename as `violates` when they can identify a concrete departure, `meets` when every requirement is established and `unknown` otherwise. Ask for the evidence. Keep the answers separate from the original votes. A repeat here measures changes on a known example.

## Two unchanged results

Consider two edits to `Measured` on a batch that passed calibration and both identifier checks.

* Compare the larger reading with `>` and send high values for retint first. The other branch still includes equality.
* Save the chip code supplied by the meter. Every route to that assignment already checked equality with the saved chip.

Both comparisons used to stop at `UNVERIFIED` because [handler selection](../../compiler/src/refine/scalar/reactions.rs) skipped the deeper edit under an unchanged first condition. Rechecking the [whole decision](../../compiler/src/refine/scalar/induction/expressions/replacement/commits.rs) now proves both. Across twenty comparisons six edits give `PRESERVED`. The eleven changes, two incompatibilities and one review remain. `ecb98eb4d292` really does change whether the machine reenters `SignOff`. It happens to leave all the shop's observations unchanged.

Run `node --test 04-bench/automatic/refine-nested.test.mjs` from the root. The [shipping example](../automatic/refine-nested.test.mjs) checks the same reasoning on a parcel's dimensions and seal. On an actual mismatch it matters whether we save the old seal or the one on the answer. Other controls change a threshold, lose an optional zero, break a computation, emit a message or change a guard.

## Second reading at 390fced

The same sixty commands ran in a clean archive of `390fced`. Two fresh agents read just the original brief and the twenty anonymous one-file reports. Neither saw the earlier scores, other mode outputs, code, example outcomes or key. Their [votes and the reports](390fced.json) can be rescored with `python3 -B 04-bench/tint/review.py 04-bench/tint/390fced.json`.

| Evidence | 13 edits that broke an example | 7 matching edits |
| --- | --- | --- |
| One file | 13 analyzed | 7 analyzed |
| Each reader | 13 violations | 7 unknown |
| Two files | 11 changed, 2 incompatible | 6 preserved, 1 review |
| With recovery | 13 analyzed | 7 analyzed |

Both readers could now identify all six previously hidden departures. The start range admitted one fewer order. The strict test for two lights rejected equality. The release test compared a chip to an order. The board could hide a result after release. The corrected batch had only one second to be read. Discard could leave a read outstanding. These were separate edits.

There were 18 distinct one-file reports, 18 with recovery and 14 for pairs. None of the three modes gave identical output for a departure and a matching edit. Both readers still had questions about reopening, duplicate inputs, malformed answers and how board values were computed. Both found “Keep chip, worst” easy to confuse with showing the saved fields. The current label specifies storage.

We used these cases to improve the [checks and their presentation](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-exact-threshold-count). Treat this as a regression test with new readers. Only the first reading measures transfer to the unseen shop. The readers are agents. Neither run measures human review speed or establishes whether a matching version meets every requirement.
