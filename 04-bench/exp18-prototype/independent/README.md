# Three builds from public documentation

On 21 December 2026, after [freezing Gamma at e6117d9a](https://github.com/miguelbranco80/gamma/tree/e6117d9a), three Codex agents started in separate contexts without implementation history. Each invented its own application, wrote a rule, built and ran the program and tried a bad edit. They received no design advice. The compiler, runtime and installed dependencies were fixed. This directory archives their work after the trial.

They could consult the [project rules](../../../AGENTS.md), [front page](../../../README.md), [walkthrough](../../../FIRST_15_MINUTES.md), [language guide](../../../QUICKSTART.md), [compiler](../../../compiler/README.md) and [runtime](../../../runtime/README.md) guides and public CLI help. Each reported using only those materials, with no implementation or benchmark code. They could read their own output and diagnostics. The only administrative clarification confirmed that the trial had started.

| Author and program | Original | One-line edit | What failed in SQLite |
| --- | --- | --- | --- |
| Agent A, [charity auction](auction.gamma) · [tests](auction.cases.mjs) | 4/4 checks proved, 4/4 tests passed | `>` to `>=`, `first_wins_ties` left open | After reopening the database, paddle 27 took the lot from 12 on a tie at 4,500 cents. One test failed. |
| Agent B, [cistern](cistern.gamma) · [tests](cistern.cases.mjs) | 4/4 proved, 5/5 passed | `>= 80` to `> 80`, `stop` left open | The pump stayed on at 800 and 801 mm. Two tests failed. |
| Agent C, [episode player](player.gamma) · [tests](player.cases.mjs) | 4/4 proved, 4/4 passed | Replace the maximum with the latest position, `record_position` left open | Rewinding from 80 to 20 also reset the record to 20. One test failed. |

All three first versions compiled. All three faulty versions compiled too. Each faulty version exited 1 under `verify --core`. It reported a possible violation without a concrete input. The independent tests supplied those examples. Agent A also ran `gamma compare`, which found a separate tie at 101 cents and changed the winner from paddle 100 to 1.

Two host edits ran against correct Gamma code. Incrementing the paddle before delivery broke three tests. Changing the [sensor](sensor.mjs) from floor to round turned 209 mm into 21% and broke one. Both values are admissible. No rule about the delivered value sees the original measurement.

Agent A added a second view to observe closure and corrected a shell wrapper using a reserved variable. No Gamma change was needed. All three programs are small, driven by local events, and have no external calls. This establishes documentation-only use by agents for that scope. It supplies no human usability observations.

## Reproduction

Use Node 24, Rust, npm and Z3. From the repository root, install with `npm ci` and `npm run build:compiler` once. Run the block in a shell. The [auction](auction.sh), [cistern](cistern.sh) and [player](player.sh) drivers expect a fresh working directory one level below `gamma-reports`. Each checks the expected negative results and exits successfully only when they occur. The generation steps below reproduce the exact input files used by the agents, compared byte for byte. The agents' own trial runs are the evidence. Repeating this block creates new observations.

```sh
(
  set -eu
  src="$PWD/04-bench/exp18-prototype/independent"
  mkdir -p gamma-reports
  for app in auction cistern player; do
    dir=$(mktemp -d "gamma-reports/$app-XXXXXX")
    echo "$dir"
    cp "$src/$app.gamma" "$dir/"
    cp "$src/$app.cases.mjs" "$dir/$app.test.mjs"
    (
      cd "$dir"
      case "$app" in
        auction)
          sed 's/if b.cents > top.cents/if b.cents >= top.cents/' auction.gamma > late-wins.gamma ;;
        cistern)
          cp "$src/sensor.mjs" .
          sed 's/reading.percent >= 80/reading.percent > 80/' cistern.gamma > late-stop.gamma
          sed 's/Math.floor/Math.round/' sensor.mjs > rounded.mjs ;;
        player)
          sed 's/let high = if e.second > p.furthest { e.second } else { p.furthest }/let high = e.second/' player.gamma > faulty.gamma ;;
      esac
      sh "$src/$app.sh"
    )
  done
)
```
