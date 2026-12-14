# `compiler/` — The `gamma` CLI (`@gamma/cli`)

Zero-crate Rust compiler for flat Bet 1 `.gamma` state machines.

## What it does

- **`gamma check <file.gamma>`** — Parses (including recursive relative `use "./lib.gamma"` imports and optional-`machine` pure library modules) and statically checks expression types (`E0110`), `where` refinements (`E0109`), `sealed type` capability firewalls (`E0503`), `linear type` flow, `Option<linear>`/`Result<linear, E>` destructuring, & read-only borrowing `if let` (`E0204`–`E0209`), closed purity (`E0101`/`E0102`), no `null` (`E0107`), `send` timeouts & argument checks (`E0311`/`E0312`/`E0318`), total linear-preserving `migrate v1 -> v2` (`E0401`/`E0402`), state-scoped & enum-match exhaustiveness (`E0602`–`E0607`), and `contract` formulas (`E0701`).
- **`gamma explain <file.gamma> [state]`** — Prints the checked control flow, source lines, ordered external operations with parameter types, closes, destinations and entry timers. Supply a state such as `Checking` to focus on its handlers.
- **`gamma build <file.gamma> <out.ts> [--runtime-import <specifier>]`** — Emits readable TypeScript (`<machine>Machine`, imported pure `fn` modules, branded `sealed type`s, `assert<Type>()` runtime refinement checks, and `sqlc`-style typed `create<Machine>(opts)` client with zero `as any`) importing from `@gamma/runtime` by default.
- **`gamma tla <file.gamma> <out_dir>`** — Emits `<Module>.tla` and `<Module>.cfg` from the shared decision tree (supporting both single-send and multi-send / `Option<linear>` machines) for TLC model checking and runtime trace validation.

The [decision tree](src/decision.rs) resolves each command argument to a declared parameter, each commit to a destination in the current schema and each entry to its timer. Both backends traverse the same branches. Pure expressions still refer to checked syntax. The finite projection has [known coverage limits](../ISSUES.md#verification--backends). `gamma explain` also shows the origin of named enum fields. `gamma tla` fails with `E0802` when it cannot resolve an assigned tag, including data-dependent helpers with different outcomes. Ordinary compilation remains available. Reading an explanation does not run TLC.

## Build & invoke

From the repository root:

```bash
cargo test --manifest-path compiler/Cargo.toml  # compiler tests only, also run by root npm test
npm run build:compiler    # runs `cargo build --release` in compiler/
npx gamma explain 04-bench/exp2-payout/payout.gamma Checking
npx gamma --version       # verifies workspace CLI wrapper (`compiler/bin/gamma`)
```

Inside any workspace package (such as `04-bench/exp1-scheduler/`), `gamma` is on `PATH` inside npm scripts (`gamma check ...`, `gamma build ...`, `gamma tla ...`).
