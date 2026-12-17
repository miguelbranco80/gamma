# Who agreed to publish this excerpt?

An editor selects 19 seconds of an interview. The speaker trims a second off the beginning and asks for anonymous credit. An earlier approval arrives late. Can it still put the original audio and the speaker's name online?

Read the [editor’s brief](packet/BRIEF.md) and [the implementation](packet/baseline.gamma). A valid suggestion replaces the draft. An invalid one clears it. The host supplies the speaker's identity and checks permission to withdraw. After acceptance, later consent, edits and withdrawal have no effect.

```gamma
on Consent(e) => {
  if e.who == speaker && e.clip == draft {
    send Gallery.publish(tape, draft.start, draft.stop - draft.start, credit(draft, speaker), timeout: 5s)
    enter Publishing
  } else { stay Awaiting(draft) }
}
```

The equality includes both endpoints and the credit choice. Remove just the start comparison. Someone consenting to `[13,31)` can then authorize publication of `[12,31)`. The listing can say **Live** and show a valid link in either case. Check what the gallery recorded too.

## Reproduce the 506 observations

Use Node 24, npm and Rust with Cargo from the repository root. The replay uses two local SQLite files per case and a real five-second timeout. The detailed review also needs the [verification tools](../../compiler/README.md).

```sh
npm ci --no-audit --no-fund
npm run build:compiler
node 04-bench/gallery/replay.mjs
compiler/bin/gamma review 04-bench/gallery/packet/baseline.gamma
```

An independent agent wrote the service against `da5cab3`, the [examples](examples.mjs), the [adapter](host.mjs), the [recording gallery](gallery.mjs) and the [edit key](recipe.mjs). The [wrapper](replay.mjs) reconstructs 20 anonymous source variants in a temporary folder. It checks the [original hashes](SHA256SUMS) and runs the [author’s tests](run.mjs) in that copy. Use `node 04-bench/gallery/replay.mjs packet` for the brief and source files as JSON.

| Configuration | Result across 22 examples per version |
| --- | --- |
| Original and six rewrites | All agreed |
| Fourteen source faults | Each had its predicted witness |
| Adapter swaps start and duration | Ten disagreements |
| Adapter returns the tape identifier as the link | Seven disagreements |

The worker closes and reopens between decisions. A second SQLite file records publication attempts and actual postings independently of the public view. In one example the gallery commits and throws before returning a link. Reopening recovers that claim as uncertain. The examples check that no new request follows. A real process kill is a [separate experiment](../sprint/README.md).

The [case names](observations.json) pin every disagreement. The host changes use the unchanged Gamma file. Reopening a continuous store with one owner, trusted identities and literal example data limits what these observations establish. The author found the generated client signature useful for sending nested records and needed the runtime guide to distinguish a pending write from an abandoned claim.

## One build, two ways to read it

At `6e4ec80`, we gave two fresh AI readers the editor’s brief and 20 anonymous short reports. Two different AI readers received the same brief and the complete reports. Neither group received the programs, original version, key, examples or a target count. The reviewers chose among a concrete departure, every requirement established, or undecided. Gamma saw only source. The two host edits have no source difference and stay outside these scores.

| Reader input | Distinct reports | Known departures flagged per reader | Matching versions flagged | Undecided per reader |
| --- | ---: | ---: | ---: | ---: |
| [11 lines each](6e4ec80.json) | 8 | 6 / 14 | 0 / 6 | 14 |
| [130–148 lines each](full-6e4ec80.json) | 18 | 14 / 14 | 0 / 6 | 6 |

Six departures and all six matching versions shared one **byte-identical** short report. Six of those misses were inevitable from that evidence alone. The long text printed the condition for accepting a draft, the new state including saved fields, and the arguments of publication. A duration of `draft.stop` passes some bounds. For a clip from 10 to 20 seconds, the reader can see immediately that this sends 20 seconds. The right duration is 10.

One-file and recovery checks returned `analyzed` on every program. Comparing the original against the candidate produced twelve `changed` and two `review` among the departures. Among the matching versions three were `preserved`, one `review` and two `unverified`. Those three inconclusive edits use facts such as the equality between the speaker and the person giving consent on the path that publishes.

All four readers left the six matching programs undecided. Startup, admission per tape, persistence and the actual timing of a timeout came up. Individual judgments are from AI readers on one application. The scores cannot measure human reading time or establish a probabilistic detection rate.

### Repeat the reading check

Use Python 3 with assertions enabled. The first two calls validate the sealed files and count votes. The others collect new packets under empty paths. Give a fresh reader only one `packet` directory. Opening the key before voting changes the experiment.

```sh
check=04-bench/gallery/review.py
python3 -B "$check"
python3 -B "$check" full
out=$(mktemp -d)
for mode in brief pair recover full
do
  python3 -B "$check" "$mode" "$out/$mode"
done
python3 -B "$check" "$out/brief" "$out/pair" "$out/recover"
```

Each complete report uses an ordered list of indices into a common dictionary of lines. Join the lines with newlines including one at the end. [The scorer](review.py) checks that text against the digest sealed for that filename before voting. New packet generation never reuses a reader’s decision.

## Does copying the other clip change the request?

The saved draft and the speaker's copy can disagree. Once the program has checked `e.clip == draft`, either copy gives the same start and duration. Similarly `e.who == speaker` lets the program use either name in the credit. A third rewrite compares the fields of the clip separately.

```sh
node --test 04-bench/automatic/refine-requests.test.mjs
```

The [comparison](../../compiler/src/refine/scalar/induction/expressions/replacement/commits.rs) checks both decision trees over the same inputs, including saved values a fresh service might never reach. It compares their committed state, timer and **every request in order** for each combination of branches that can occur together. It can prove the two expressions equal inside the gate while allowing them to differ outside it. The unchanged generated program, protocol and enforcement remain part of the comparison.

The [controls](../automatic/refine-requests.test.mjs) compare each source edit both ways. All six agreeing edits now have proofs. None of the other fourteen does. Rerunning the `pair` command above gave six `preserved`, twelve `changed` and two `review`. The remaining two are keeping an older draft and interpreting uncertainty as refusal. A separate parcel program tests two requests, order, extra copies, timeouts, cutoffs and a failed calculation. The proof covers decisions from a fresh instance. Nothing here guarantees a successful external call or an upgrade of a live request.

One subtlety is where evaluation ends. The tests compare the original gate and three rewrites on 648 combinations each, including states that the program never builds. When the saved and approved start are both 1 and the end is 0, all versions compute −1. The shared runtime then rejects that duration as an invalid `Nat`. An arithmetic overflow or an eager refinement failure inside a replaced argument blocks this proof even if later validation would have rejected the command anyway.
