# Can I change the pickup name without losing the print job?

The owner expects a singer to be able to change the pickup name during
printing. In `m04` that edit does one thing differently.

```diff
- if n.name != "" { stay Printing(s with { pickup: n.name }) }
+ if n.name != "" { enter Printing(s with { pickup: n.name }) }
```

In the [SQLite trial](counter.test.mjs), changing the name before
dispatch cancels the only print request. Changing it inside the adapter
leaves a print job the room may have received, with no way for its reply
to finish this order. The public card still says `printing` after restart.

Both readers given the decision table thought the change was safe.
They saw unchanged order fields and no second send. Both source readers
reserved judgment. The brief and full report showed the reachability of
an idle state with no way out. The comparison showed the pending request
disappearing after `Edit → Confirm → Nominate`. All six of those readers
caught it.

## First reading at `afc257f3`

The [application](README.md) and [owner requirements](owner.txt) came
from a separate agent with the programming guide, compilation and
runtime tools. It built the complete set of inputs before seeing any
automatic review. The [recorded hashes](../../journal/2026-12-18-before-the-counter-opens.md)
fix the five original files and all seventeen program texts.
The compiler received only source. Sixteen edits include eight mistakes,
four deliberately changed requirements and four equivalent rewrites.

Each row below represents two separate agent readers. They got the same
instructions and results, with equivalent wordings allowed in their
reasons. Each pair obtained the same counts. No reader got labels or
another reader's vote. Only comparison readers were told that the
earlier program met the requirements.

| Evidence | Different texts | Lines across 16 edits | Correct per reader | Unknown | Wrong |
|---|---:|---:|---:|---:|---:|
| Source | 16 | 1,311 | 15 | 1 | 0 |
| Brief | 6 | 129 | 4 | 12 | 0 |
| Decisions | 16 | 810 | 15 | 0 | 1 |
| Full | 16 | 2,713 | 16 | 0 | 0 |
| Comparison brief | 13 | 87 | 16 | 0 | 0 |

The [answers](readers-afc257f3.json) measure judgments on this exercise.
They give no estimate of human review time. All seventeen single-file
runs reported `analyzed`. With a reference Gamma preserved the four
refactors, replayed eleven changes and replayed a difference for the
incompatible `m12`, which stops handling pickup changes while printing.
None of these findings chooses between a six-copy and an eight-copy
pack on its own.

## Repeat the measurement

Use the [usual tools](../../scripts/README.md#tools) from the repository
root. For the original text use the compiler and renderers at the
pinned revision.

```sh
d=04-bench/exp15-counter
node "$d/counter.test.mjs"
node "$d/reading.mjs" score "$d/readers-afc257f3.json"
tmp=$(mktemp -d)
mkdir "$tmp/version"
git archive afc257f3 | tar -x -C "$tmp/version"
(cd "$tmp/version" && npm ci && npm run build:compiler)
export GAMMA_ROOT="$tmp/version"
node "$d/reading.mjs" collect "$tmp/run"
node "$d/reading.mjs" prepare "$tmp/run"
node "$d/reading.mjs" compare "$tmp/run" "$d/readers-afc257f3.json"
```

The [driver](reading.mjs) rebuilds the manifest and input hashes.
For another reading, copy only one `reader-<format>` directory to each
reader. Add `votes1.json` and `votes2.json` keyed by edit ID with `vote`
and `reason` to each corresponding directory after the readers finish.
Use `node "$d/reading.mjs" freeze "$tmp/run" afc257f3 "$tmp/new.json"`.
Keep runs on subsequent compilers separate from this first reading.
