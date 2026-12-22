# Portable compressor recalls

> To reproduce the command for `reply-coverage-audit.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/exp9-field-recalls/README.md) at `374f09b4`. The rebuild retired that script.

A crew files an order at the river yard. Before the ticket comes back,
the compressor moves to the hill and another recall arrives. Then the shop
loses power. Which yard gets each order?

Read the [shop’s rules](OWNER.md) and the [Gamma program](main.gamma).
The [crew](crew.mjs) has its own SQLite file. It gives the same ticket
for repeated requests with the same compressor serial and notice number.

## Run the shop

Use Node 24 with npm and Rust with Cargo. From the repository root run

```sh
npm ci
npm run build:compiler
cd 04-bench/exp9-field-recalls
node run.mjs original
```

The command checks and builds the program, exercises all six histories
and removes its temporary databases. The [expected results](histories.mjs)
are written by hand. Each history checks the public answer after each
step, the sequence of requests, the crew’s saved orders in ticket order
and whether the shop has finished its work.

| History | What happens |
| --- | --- |
| rounds | A repeat, an old notice and a gap between notices |
| queue | Three orders with two moves before the first reply |
| lost | The crew saves the order but its reply times out |
| power | A worker exits after saving an order, with a move already waiting and another compressor on the same notice |
| backlog | A dispatch fails to arrive, the search times out and new notices arrive before the retry |
| late | The original request arrives after an empty search and before the replacement |

## Compare edits

To collect the source files without reading the answers, use a new directory.
The export contains only `original.gamma`, 22 edits and their SHA256 checksums.

```sh
node recipe.mjs export recall-sources
(cd recall-sources && shasum -a 256 -c SHA256SUMS)
```

Both the export and the runner check the [frozen inputs](SHA256SUMS),
including the owner brief, the histories and all generated edits.
The [recipe](recipe.mjs) recreates each edit from the original.
The compiler receives only a single Gamma source at a time.

```sh
node run.mjs
node run.mjs cc22
```

The full run checks the exact set of histories expected to differ for
each entry in the [answer key](answers.tsv). Use one ID to see the first
difference in each affected observation. In `cc22` the second search
asks about a yard instead of a serial. The final ledger and displayed
ticket both look right.

On Node 24.22.1 with Gamma at `b61e3e2`, all 25 builds and 150 histories
matched the key. Five refactors matched the original throughout. Fifteen
mistakes and two deliberate policy changes each affected at least one
history. The two remaining cases change only the crew. One loses the bay
number in a stored address. The other returns a different compressor’s
ticket after restart.

## Limits

The [driver](exercise.mjs) runs one worker at a time. It uses a real
process exit for the lost reply in `power` and supplies timeout replies
directly in other histories. It assumes one shop database and stable
serials. The crew’s unique key prevents duplicate rows even if the
original request arrives late. Six histories cannot establish equivalence
for every input or guarantee a reply from a crew that stays offline.

## What a reader could tell at `b61e3e2`

The [review trial](reading.mjs) ran 23 single programs, 22 comparisons
against the original and 23 recovery checks before scoring. The compiler
saw files called `app.gamma` and, for comparisons, `before.gamma`.
It saw none of the six histories or the shop's rules.

All 23 single files received `ANALYZED`, including all 15 mistakes.
All 23 recovery checks sampled executions. The comparisons replayed
13 changes and four incompatible upgrades, covering all 15 mistakes and
both intentional changes of policy. Three refactors proved equivalent
on fresh starts. A constructor helper and a renamed state parameter
remained unverified. [Two later structural proofs](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#can-i-extract-the-order-constructor) cover those rewrites. Both crew-only errors share the original Gamma file
and are outside this comparison.

**A replay can answer the wrong question.** The shop only uses positive
numbers. The first difference for `a43e`, changing `>` to `>=`,
came from notice zero. The `rounds` history catches it with a repeated
positive notice. A [later comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-happened-to-the-second-notice) keeps the zero and adds a repeat of one. In `48bf` and `65c1`, notice 100 was already in flight
when the comparison observed a change in deferral of another 100.
Losing a *newer* recall is what hurts the shop. See the
[stored traces and votes](readers-b61e3e2.json).

Two fresh agent sessions per row received the rules, the same assumptions
about the runtime and crew, and 22 opaque files each. They could group
identical evidence. Only the last row was told it had a known good
reference. The decisions and short views were rendered from the saved
reports. Full text was captured from the command. Scores count correct
classifications for one reader. Both readers in each row gave the same
answers on every edit. Neither issued a wrong classification.

| Evidence | Total lines | Distinct texts | Mistakes / 15 | Policy changes / 2 | Refactors / 5 | Unknown / 22 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gamma source | 1,636 | 22 | 15 | 2 | 5 | 0 |
| `--brief` | 241 | 9 | 4 | 0 | 0 | 18 |
| `--decisions` | 671 | 14 | 9 | 1 | 0 | 12 |
| Full single review | 3,249 | 20 | 14 | 1 | 0 | 7 |
| Reference comparison `--brief` | 119 | 19 | 11 | 2 | 3 | 6 |

Fourteen edits with different expected judgments had identical briefs.
Nine shared one decision view. That view omitted both successful replies
and the fate of events arriving while the shop waited. A reader with
just that text cannot tell whether the shop saved the ticket.
Even the much longer full review left the refactors unresolved.

The agents could read across candidates. They shared a model family,
had a stated business brief, and had no time limit or access to the key.
This measures their judgments on a single program. It gives no human
review times. The shop histories remain the independent oracle.

## Reading the same 22 edits again

After working on the failures we repeated the 68 commands at
`adfbc78`. Eight fresh agent readers each saw one of the four
report formats, the same [owner brief](OWNER.md) and the original
assumptions. They had no answer key. We kept the original source
score because the programs were unchanged. See the
[frozen reports' hashes and individual judgments](readers-adfbc78.json).

| Evidence | Earlier correct | Now correct | Unknown | Lines across 22 | Distinct texts |
| --- | ---: | ---: | ---: | ---: | ---: |
| `--brief` | 4 | 6 | 16 | 242 | 11 |
| `--decisions` | 10 | 21 | 1 | 1,113 | 18 |
| Full single review | 15 | 21 | 1 | 4,158 | 20 |
| Reference comparison `--brief` | 16 | 22 | 0 | 125 | 18 |

The two readers in every group agreed on every judgment. No reader
gave a wrong answer. Both decision readers identified all 15 mistakes,
one of the two deliberate policy changes and all five refactors. They
could now see [whose yard goes to the crew](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-yard-gets-the-next-order)
after the first order finishes. Both left `de46` open. Gamma showed
the crew ticket being saved and omitted the formula for the Ready
screen. Neither full report reader could resolve it either.

All 23 single programs still returned `ANALYZED`. The comparisons
replayed all 17 departures from the owner brief and proved all five
refactors equivalent on fresh starts. The previous release and the
owner's requirements were separate sources of evidence. Only the
paired readers had the release. All had the requirements.

This is a regression on a familiar application, with longer decision
reports. The source already scored 22. The experiment measures
whether the explanation omits useful facts. It cannot isolate which
change helped, show an advantage over reading Gamma, or measure
human review time.

### What was hidden on the screen?

A [later read check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#is-the-ticket-actually-displayed)
now prints both choices for `de46`. With notice 7 both versions
save the same crew ticket. The edited view displays “Order on file”.
The scores above are frozen observations from before that change.

At `7652e42` we repeated all 68 commands and gave just the decision
view to [two new readers](readers-7652e42.json). The instructions
and 21 of the 22 reports were byte-identical. Only `de46` differed.
Across the 22 reports there were 1,112 lines, one fewer than before.
Each reader identified the 15 mistakes and both deliberate policy
changes, and accepted the five refactors. Both cited the missing
ticket. This checks the explanation on a known case. The source
already supported all 22 judgments. Neither reading experiment
measures time saved for a human.

### What if the yard changes during lookup?

In `8db1` a deferred move takes effect as soon as the lookup
starts. The screen can show a new yard while the lookup is
still pending. A later retry can send the crew to that new
yard. [Keeping the pending request separate](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#which-work-survived-a-restart)
lets Gamma explain the display after both timeout and worker loss.
Together with the earlier checks, all 138 public results across
the 23 versions have a conditional explanation. This includes
the edits that send the crew to the wrong yard.

From the repository root with the [review tools](../../scripts/README.md#tools)
installed, run

```sh
scratch=$(mktemp -d)
node 04-bench/exp9-field-recalls/recipe.mjs export "$scratch/src"
node 04-bench/automatic/reply-coverage-audit.mjs "$scratch"/src/*.gamma
compiler/bin/gamma review "$scratch/src/8db1.gamma" --decisions
```

### Recheck or repeat the trial

From the root with Node 24, rescore the saved judgments without a compiler.

```sh
d=04-bench/exp9-field-recalls
node "$d/reading.mjs" score "$d/readers-b61e3e2.json"
node "$d/reading.mjs" score "$d/readers-adfbc78.json"
node "$d/reading.mjs" score "$d/readers-7652e42.json"
```

To reconstruct the evidence, install the [review tools](../../scripts/README.md#tools)
including Z3 and export `TLC_JAR` with its absolute location. Use a
fresh directory. `GAMMA_ROOT` selects a complete checkout or archive
and defaults to the current tree. Keep the current trial script.

```sh
d=04-bench/exp9-field-recalls
scratch=$(mktemp -d)
mkdir "$scratch/version"
git archive b61e3e2 | tar -x -C "$scratch/version"
(cd "$scratch/version" && npm ci && npm run build:compiler)
export GAMMA_ROOT="$scratch/version"
trial="$scratch/trial"
node "$d/reading.mjs" collect "$trial"
node "$d/reading.mjs" prepare "$trial"
node "$d/reading.mjs" compare "$trial" "$d/readers-b61e3e2.json"
```

For the second run replace both occurrences of `b61e3e2` above with
`adfbc78` and start with another empty directory. Use `7652e42` for
the decisions-only follow-up.

`compare` checks exit codes, source, reports, rendering, traces, text
hashes and packet instructions. `score` checks the frozen input digest,
reader assignments, votes and identical-text consistency. It cannot
regenerate a reader's judgment.

For a new trial give each independent reader a fresh copy of one
`reader-*` directory before adding any votes. Ask them to read only
`TASK.md`, `OWNER.md` and the 22 inputs, without running any programs.
Collect their answers as `votes1.json` and `votes2.json` in the packet
directory. Each file maps every ID to an object with `vote` and a short
`reason`. Use `node "$d/reading.mjs" freeze "$trial" REVISION results.json`
with the compiler's short commit hash. Optional view names after the
output restrict scoring to completed reader groups.
