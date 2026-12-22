# Three authors using the public documentation

The task was to write original applications for a ferry, a film festival and a workshop. Separate coding agents chose the business rules and wrote the implementations, companion specifications and test histories. Each started without the other authors' work or the parent conversation. They report using only the root README, QUICKSTART, the compiler guide and public CLI output. These are agent trials, with no human review measurements or live service deployments.

The [frozen compiler](https://github.com/miguelbranco80/gamma/tree/c5069d2f/compiler) and [runtime](https://github.com/miguelbranco80/gamma/tree/c5069d2f/runtime) stayed unchanged while they worked. We copied each application byte for byte and reran it from here. The notes below summarize author reports and independent reruns.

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
