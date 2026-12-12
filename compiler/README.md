# `compiler/` — The `gamma` CLI (`@gamma/cli`)

Zero-crate Rust compiler for flat Bet 1 `.gamma` state machines.

## What it does

- **`gamma check <file.gamma>`** — Parses and statically checks `linear type` flow (`E0204`–`E0208`), closed purity (`E0101`/`E0102`), no `null` (`E0107`), `send` timeouts & argument checks (`E0311`/`E0312`/`E0318`), total linear-preserving `migrate v1 -> v2` (`E0401`/`E0402`), state-scoped & enum-match exhaustiveness (`E0602`–`E0607`), and `contract` formulas (`E0701`).
- **`gamma build <file.gamma> <out.ts> [--runtime-import <specifier>]`** — Emits readable TypeScript (`<machine>Machine` + `sqlc`-style typed `create<Machine>(opts)` client, typed `<Machine>Externals`, per-send reply unions, closed `<Machine>Event` union, zero `as any`) importing from `@gamma/runtime` by default.
- **`gamma tla <file.gamma> <out_dir>`** — Emits `<Module>.tla` and `<Module>.cfg` from the exact same checked AST for TLC model checking and runtime trace validation.

## Build & invoke

From the repository root:

```bash
npm run build:compiler    # runs `cargo build --release` in compiler/
npx gamma --version       # verifies workspace CLI wrapper (`compiler/bin/gamma`)
```

Inside any workspace package (such as `04-bench/exp1-scheduler/`), `gamma` is on `PATH` inside npm scripts (`gamma check ...`, `gamma build ...`, `gamma tla ...`).
