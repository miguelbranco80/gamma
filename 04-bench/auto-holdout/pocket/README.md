# Pocket Copy

> To reproduce the commands including `receipt-equations.mjs`, use [the archived experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/auto-holdout/pocket/README.md) at `374f09b4`. The rebuild retired those review scripts.

An album owner asks for a small offline copy of a photo. If the library loses the answer, the app can ask which file it made. What if the file is still on the way? A lookup that says “missing” has to leave the owner a way to check again.

An independent agent built [the program](pocket-copy.gamma), [requirements](requirements.md), [15 separate edits](edits.mjs) and [an oracle](oracle.mjs) before seeing any compiler findings. Only the two program texts went into each release comparison. Each single-file review received the candidate alone. Two other agents got the requirements and one anonymous report per program, one reader with short reports and one with full reports. Each could compare entries. Nobody gave the compiler a policy, requirements, earlier examples or the edits' labels.

## Run from the repository root

Use Node 24, Rust and npm. For review, [install the verification tools](../../automatic/README.md) including Z3 and TLC. The oracle uses a simulated album, synthetic identifiers, real SQLite and a worker subprocess. It needs no photos or network. Use a new output directory.

```sh
npm ci
npm run build:compiler
app=04-bench/auto-holdout/pocket
out=$(mktemp -d)
node "$app/trial.mjs" --freeze "$out/release"
(cd "$out/release" && shasum -a 256 -c answers.sha256)
node "$app/refine.mjs" "$out/release"
mkdir "$out/reviews"
for mode in single recover pair
do
  node "$app/../blind-review.mjs" "$mode" "$out/release/blind" "$out/reviews"
done
node "$app/../blind-review.mjs" results "$out/release/blind" "$out/reviews" > "$out/fresh.json"
node "$app/../dispatch/score.mjs" "$out/release" "$out/fresh.json"
node "$app/../dispatch/score.mjs" "$out/release" "$app/first.json" "$app"
```

[The runner](trial.mjs) checks and builds every program. The original and the four intended refactors each ran 684 cases, including 648 combinations of image dimensions, orientation, transparency and compact mode. An independent integer ratio computes expected dimensions. Each other edit ran 36 cases. Each new policy also passed its revised expectations. Two deliberately wrong adapters per run changed either the outgoing photo identifier or the returned file reference. The library trace caught the first. The public view caught the second.

One worker exits inside the adapter after recording the save to a separate file. The next process opens the same database. The original asks for the existing file and shows it to the owner. This tests process loss with a retained ledger. It assumes the library honors its replies.

## First reading at b4a7982

The sealed answer key had SHA-256 `d0298dbbe588a302ad1158a4ea281ab796c1a27aff055a599aadc99f34af3573`. We locked the [compiler results](first.json) (`f3374e8473aa45c3851cd30e591c595c3d6d620def7ac133b220b778540f3309`) and both readers' predictions before opening it. The codes depend on source content. Use the final command above to check them together.

| Edit | Release comparison | [Short reader](reader-short.json) flagged | [Full reader](reader-full.json) flagged |
| --- | --- | ---: | ---: |
| Six mistakes | Five changed, one calculation failed | 4 | 5 |
| Five new policies | Three changed, two incompatible | 1 | 2 |
| Four intended refactors | Two preserved, one incompatible, one unverified | 0 | 0 |
| Original | No comparison | 0 | 0 |

The one-file and recovery runs each failed only the calculation that can return zero pixels. All other programs were analyzed. That verdict says the report is available. It leaves the owner to judge the behavior.

Both readers missed a definitive rejection on a missing record. The full reader also accepted all three changes to size, rounding and file format. A release comparison can show the difference without saying which policy is right. The full reader considered one refactor unclear, the short reader considered all four unclear. These are two agent readings with access to the other reports. They do not measure human review speed or accuracy.

Two unchanged programs exposed limits in the verifier. Writing a pixel range with strict inequalities triggered interface incompatibility. Normalizing the final answer through an optional file defeated the helper comparison. Passing the 684 examples alone cannot certify either rewrite.

## The same decision through an optional value

After creating the release above, try the file whose hash starts `1b71cf` in both directions.

```sh
base="$out/release/blind/original.gamma"
edit=$(find "$out/release/blind" -name '1b71cf*.gamma')
compiler/bin/gamma review "$base" "$edit"
compiler/bin/gamma review "$edit" "$base"
node --test 04-bench/automatic/refine-cases.test.mjs
```

Each caller of the extracted helper constructs either `Some(file)` or `None` at the call. Select the corresponding arm on a [checked copy](../../../compiler/src/refine/normalize/option.rs). Preserve the existing call to `ready` and its validators. Only validated reads can disappear, including arguments discarded by the selected branch. The other route returns a declared unit case. The compiler rechecks the copies and compares the whole generated programs. Both directions now report `PRESERVED`. The [independent library tests](../../automatic/refine-cases.test.mjs) change a selected field, a failure result and unused arguments that can still fail before the call.

## What is the size rule?

[Review the original alone](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#how-much-does-each-number-shrink) and compare the short report with the versions starting `6e0ead` and `746af9`. One rounds to the nearest pixel with ties up. The other raises the standard limit to 2,048. Neither was flagged by the first full reader. After opening the key, the scaling check proved a rule on 15 of the 16 programs and replayed 240 SQLite histories. Removing the one-pixel minimum prevented the proof. The original calculation failure still surfaces. These are regression results on disclosed edits.

## Which pixel counts are valid?

The fourth refactor writes `self > 0 && self < 100001` for `self >= 1 && self <= 100000` and changes a zero test inside `fit`. Both declarations accept the same integers. [The interval comparison](../../../compiler/src/shape/bounds.rs) is restricted to direct integer aliases in standalone v1 programs. For a fresh proof we must also exclude observable changes in errors. A calculation on a valid input that can still fail a validator leaves this check open. A caller who directly submits an invalid image dimension can still see different predicate text.

```sh
node --test 04-bench/automatic/refine-bounds.test.mjs
node 04-bench/automatic/refine-intervals.mjs
```

[The independent matrix](../../automatic/refine-intervals.mjs) classified all 968 ordered comparisons across 22 predicates and two primitive types. It includes strict, reversed and negative bounds, empty intervals and both ends of the safe integer range. The separate [regressions](../../automatic/refine-bounds.test.mjs) also cover reopened SQLite state, dependency changes and a timeout exceeding its own declared limit.

[The release gate](refine.mjs) now proves all four refactors in both directions. It checks the hashes and reruns the eight solver scripts. It also requires that neither direction for any of the eleven behavior changes is accepted as equivalent. An open comparison alone cannot tell a maintainer what changed. These are post-disclosure checks.

## When a record is missing

```sh
compiler/bin/gamma review "$app/pocket-copy.gamma" --brief
compiler/bin/gamma review "$out/reviews/single"/8495ff*/app.gamma --brief
node 04-bench/automatic/receipt-equations.mjs --alternatives "$out/reviews"
```

In the original, `Missing` and `TimedOut` both lead to `Unconfirmed`. The owner can still tap `CheckAgain`. If the album then reports `Found`, the owner sees `Ready`. In `8495ff`, `Missing` goes straight to `Failed`, a final answer. Both original readers missed this. A separate edit sends `Album.save` again when the worker restarts. A repeated request might be safe under an album guarantee. The goal here is to let the owner see the request.

[Replaying the alternatives](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/after-read.test.mjs) after disclosure reached all 16 versions in 102 histories. Fifty replaced the worker and 60 tried a later answer to the same lookup. The runtime opens SQLite again and recovers the existing claim. This particular test uses a simulated service and a new worker in one process. The independent oracle also tests process death.

## When does the app request PNG?

```sh
compiler/bin/gamma review "$out/reviews/single"/4ac9*/app.gamma --out "$out/icon"
z3 "$out/icon/current/text-choice-0.smt2"
node --test 04-bench/automatic/text-choice.test.mjs
```

The original chooses PNG when the photo is transparent. The icon edit adds a second reason. The reports can now show these four actual queued requests.

| Height | Width | Transparent | Format |
| ---: | ---: | :--- | :--- |
| 256 | 256 | No | PNG |
| 257 | 256 | No | JPEG |
| 256 | 257 | No | JPEG |
| 257 | 256 | Yes | PNG |

The [field check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-decides-the-label-on-a-request) gave `sat`, `sat`, `unsat`. Either output is possible. There is no exception to the displayed rule in the translated expression. Across all 16 versions it recovered 15 flag choices and one compound choice with 34 SQLite runs. One of those programs separately fails on a size calculation. A result about format on commit leaves that failure intact.

## Second reading at 51923e3

[Compiler results](second.json) for the same source hashes, including a new [short reading](reread/reader-short.json) and [full reading](reread/reader-full.json). The tool author knew the cases. The new readers received only the requirements and the anonymous single-file reports for their format. They could compare the 16 entries. Each gave a reason before scoring. This measures two agents on a disclosed regression set. It leaves human effort and transfer to new applications open.

| Edit | Release comparison | Short reader flagged | Full reader flagged |
| --- | --- | ---: | ---: |
| Six mistakes | Five changed, one calculation failed | 6 | 6 |
| Five new policies | Three changed, two incompatible | 5 | 5 |
| Four intended refactors | Four preserved | 0 | 0 |
| Original | No comparison | 0 | 0 |

The one-file verdicts were unchanged. Both readers cited the actual missing-record decision and the second save on owner replacement. Both left the same refactor unclear. In `020c420` the program applies one ratio even when a picture fits. Single-file induction returned an incomplete answer, and the report left sizing and format out. Comparing the releases proved the rewrite preserved behavior.

```sh
node "$app/../dispatch/score.mjs" "$out/release" "$app/second.json" "$app/reread"
```

[These results](second.json) have SHA-256 `ea134050abba1a81c37b94214386bef96ee6127dcacc07b6ac1fcac9b1eb9190`. The short report bundle had `bb7e5d3757c494949f5272f3c2fc282c527cdef0bfcc0e4cfe6d9def5ee244e0` and the full bundle had `ae0e903bb0be9732086ac6bcaa8ecb4c5cded65fd86c6fc032d348f10a726bfe`.

## One unresolved guess

The readers left `020c420` unclear in the second study. A question about whether the saved width was at least the saved height ran past the solver limit. Discarding that candidate and rechecking the full set of remaining facts recovered the scaling and format rules. The new [state check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/induction.test.mjs) injects a false answer during discovery. The separate certificate rejects it.

```sh
compiler/bin/gamma review "$out/reviews/single"/020c420*/app.gamma --out "$out/ratio" --brief
z3 "$out/ratio/current/induction.smt2"
node --test 04-bench/automatic/induction.test.mjs 04-bench/automatic/scale-law.test.mjs
```

Across the 16 versions after this change the experiment checked all 16 format rules and 15 size rules. The remaining edit still failed on a zero dimension. All 176 saved solver queries replayed with the expected 687 answers. Solver timing can affect which candidates survive discovery. Neither set of reader predictions was rerun for this change.
