# Gull FM excerpt desk

> To reproduce the command for `caller-brief.test.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/aircheck/README.md) at `374f09b4`. The rebuild retired that script.

[The station brief](BRIEF.md) describes this fictional radio service. The
[Gamma machine](desk.gamma) handles sign-off, withdrawal, cue conflicts and
recovery. No network services or proof tools are involved.

From a Gamma checkout with the workspace installed, Node 24 and Rust available,
run the following commands.

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/aircheck
out=$(mktemp -d)
gamma check desk.gamma
gamma build desk.gamma "$out/generated.ts" --local
node run.mjs "$out/generated.ts"
rm "$out/generated.ts"
rmdir "$out"
```

Expect `18 histories passed`. [The examples](histories.mjs) specify each
public answer, command and resulting playout row independently of the machine.
[The driver](run.mjs) runs the generated client with one SQLite file for Gamma
and another for playout. Each history starts from fresh files.

A step drives one worker sweep. A restart closes and reopens both databases.
The crash case exits a child process in the write adapter after insertion
and before returning a reply. Other steps simulate transport loss, including
a write that reaches playout after a read has already found the cue absent.

Reissuing the order is safe here because playout enforces a unique, immutable
row per cue. The examples assume a single recovery owner and trusted staff
identities. They give concrete executions and leave arbitrary sequences,
permanent outages and simultaneous workers unchecked.

## First reading at 830de3c

A different agent wrote the brief first, used the public docs to build the machine and
froze the [edits](edits.json), inputs and expected answers before seeing the review
output. We ran the reviewer on anonymous files without an owner policy or a copy
of the brief. Two new AI readers each saw only the brief and the 18 individual
short reports in the same order. Their judgments and all three sets of reports
were saved before opening the key. This measures two readings of one application.
It gives no estimate of human review time.

| Observation | 11 edits that changed a history | 7 edits that matched every history |
| --- | --- | --- |
| One file | 11 analyzed | 7 analyzed |
| One file with recovery | 11 analyzed | 7 analyzed |
| Each reader | 4 violations, 7 unknown | 7 unknown |
| Against the original | 11 changed | 4 preserved, 2 review, 1 unverified |

The readers spotted a conflict shown as pending, a partial comparison with the
stored cut, a changed length on retry and a read by reel instead of cue.
They couldn't see who could sign or withdraw, or tell whether the length
included the station ID.

**Six mistakes and five matching edits printed exactly the same report.** A reader
making the same decision for identical text could flag at most five of eleven
mistakes without also flagging a matching edit. Enabling recovery left the same
collision. Even distinguishing all the programs would still leave the station
to say whether a live cut needs two DJs.

A matching history means the screens, calls and playout rows agreed at all 82
steps across the 18 histories. It leaves other inputs and internal differences
open. For example, `d2cc497d18b5` reenters `Open` on a producer's signature.
It changes the decision's `entered` flag even though our observations agree.
A comparison can reasonably ask for review.

## Second reading at 2aff719

After tuning the [short decision sequence](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#who-can-sign-or-withdraw) on this desk, we repeated the experiment with two new AI readers. Both saw the same station brief and anonymous short reports. Neither saw the programs or key. This time each identified all eleven departures, flagged none of the matching edits and left all seven undecided. The reports still leave questions open about which labels staff see, the effect of a late withdrawal and what happens after restart.

| Observation | 11 edits that changed a history | 7 edits that matched every history |
| --- | --- | --- |
| One file | 11 analyzed | 7 analyzed |
| Each reader | 11 violations | 7 unknown |
| Against the original | 11 changed | 6 preserved, 1 review |
| One file with recovery | 11 analyzed | 7 analyzed |

The ordinary short review produced 17 distinct reports. Only two matching edits shared one. With `--recover` the same six mistakes and five matching edits as before still shared one report. Extra recovery findings displaced the entire decision sequence. No reader scored the recovery output.

One example is `db0b08727eb6`. DJ A signs. The producer signs and replaces the saved DJ without a visible change. A signs again and can now clear a live cut alone. A reader can see the mistake because the report distinguishes keeping the first DJ from staying in the same state and saving the new caller. Gamma needs the station's rule to call this a mistake.

## Reproduce

From this directory after building the compiler, run

```sh
node --disable-warning=ExperimentalWarning replay.mjs
node --disable-warning=ExperimentalWarning host-controls.mjs
python3 -B score.py
python3 -B score.py 2aff719.json
```

[Replay](replay.mjs) reconstructs each anonymous program from the [source hashes](index.json) and edits. It compares every step to the station examples,
checks [which histories differed](traces.json) and checks the original digest
of all 342 traces. Expect 33 differing histories. [Two host controls](host-controls.mjs)
replace a conflicting row and change the lookup key. Both must break an example.

[Scoring](score.py) expands the [first reports](830de3c.json) or [second reports](2aff719.json), checks their
original hashes, exit codes and ballots, and groups byte-identical output.
To collect a new set with the current compiler, use [the capture script](observe.py).

```sh
dir=$(mktemp -d)
for mode in brief pair recover
do
  python3 -B observe.py "$mode" "$dir/$mode"
done
python3 -B score.py "$dir/brief" "$dir/pair" "$dir/recover"
```

Give fresh readers only `$dir/brief/packet`. Ask them to report `violates`,
`meets` or `unknown` for each file and explain the evidence. Keep old votes
attached to the original reports. Once we've used the results to improve the
tool, another reading on this desk tests those improvements on a known case.

## Reconstructing the order

After [checking every writer](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-a-retry-safely-rebuild-the-order),
repeating the 18 comparisons at `2aff719` preserved six of the seven matching edits. It
exposed all eleven changed cases. The two new proofs cover rebuilding the
whole cut (`44c48d2bbf36`) and reading the launch cue directly on a repeated
lookup (`6a7e879683ca`). The entry marker (`d2cc497d18b5`) still differs. A [separate proof about the views](../automatic/view-split/README.md#does-entering-the-same-state-change-the-answer) establishes what the station can see.
This is a repeat on exposed cases. It does not update either original ballot.

## What does recovery add?

Compare the two readings from the checkout root.

```sh
compiler/bin/gamma review 04-bench/aircheck/desk.gamma --brief
compiler/bin/gamma review 04-bench/aircheck/desk.gamma --brief --recover
node --test 04-bench/automatic/caller-brief.test.mjs
```

The [selection](../../compiler/bin/model/brief.mjs) can now keep a complete sequence that fits in the ordinary eight findings and add up to two restart findings. The actual crashes and recipient observations still matter. Longer groups and other programs can still lose detail.

We reproduced the frozen recovery reports at `2aff719` byte for byte and then reapplied the new selection to those same 18 evidence files. All 144 ordinary findings remained, along with all 36 restart findings. Only two matching edits shared a report. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/caller-brief.test.mjs) also runs the changed DJ example through the CLI with actual worker interruptions. The archived reports and votes above refer to the older selection.
