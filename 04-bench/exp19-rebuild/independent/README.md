# Three authors using the public documentation

The task was to write original applications for a ferry, a film festival and a workshop. Separate coding agents chose the business rules and wrote the implementations, companion specifications and test histories. Each started without the other authors' work or the parent conversation. They report using only the root README, QUICKSTART, the compiler guide and public CLI output. These are agent trials, with no human review measurements or live service deployments.

The [frozen compiler](https://github.com/miguelbranco80/gamma/tree/c5069d2f/compiler) and [runtime](https://github.com/miguelbranco80/gamma/tree/c5069d2f/runtime) stayed unchanged through [the archived trial](https://github.com/miguelbranco80/gamma/tree/2ae8d9da/04-bench/exp19-rebuild/independent). The [inventory](../inventory.mjs) compares the two Git trees. After that trial, cleanup removed an unused TLA+ template whose loader had already been deleted. We copied each application byte for byte and reran it from here. The notes below summarize author reports and independent reruns.

## Programs

- [FerryDeck](ferry/README.md) seals a manifest and sends it to a harbour office.
- [SpacerTicket](workshop/README.md) requires fresh approval after a revised order.
- [FestivalCue](festival/README.md) reconciles a possibly lost playlist cue. The [negative control](festival/entry-timer/README.md) preserves a conditional clock calculation.

## Setup

From the repository root with Node 24, Rust, Z3, Java and the [model tools](../../../scripts/README.md#tools) on the path, run

```sh
npm ci
npm run build:compiler
npm run tools:tlc
```

## Replay all three

```sh
node 04-bench/exp19-rebuild/independent/run.mjs
```

The [driver](run.mjs) checks each complete application and reproduces its archive. It requires one additional peak for the workshop and three additional properties for the festival, including the strict dispatch deadline. Every edit must type-check and fail the intended example. A nonzero exit alone cannot satisfy a control. The two timing controls have passing examples and unsatisfied requirements.

| Application | Requirements | Tests | Orders | Assertions | TLC states |
| --- | ---: | ---: | ---: | ---: | ---: |
| FerryDeck | 18 | 8 | 14 | 65 | 18 |
| SpacerTicket | 17 | 9 | 10 | 37 | 19 |
| FestivalCue with nondecreasing time | 25 | 23 | 24 | 106 | 201 |
| Total | 60 | 40 | 48 | 208 | |

Across eight deliberate edits, four produced a refutation of at least one required property. Another two left a required proof open. All eight failed their independent examples. The remaining two passed the entire list of verification requirements. Both sent valid data different from the saved decision. The [ferry](ferry/app.test.gamma) and [workshop](workshop/app.test.gamma) have explicit payload assertions for that reason.

These faults were chosen by the app authors. This is a demonstration of how the tools interact. The [separate frozen transfer trial](../../exp16-transfer/results.md) uses previously recorded independent expectations.
