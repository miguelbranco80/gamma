# AGENTS.md — Working Rules for `gamma`

This repository is a long-lived personal CS, programming-languages, and systems-verification lab owned by Miguel Branco. Follow these rules whenever adding notes, experiments, code, or proofs so the repository stays legible over months instead of turning into a dump of disconnected markdown files.

## 1. Where everything goes

| Directory | What belongs here | What does NOT belong here |
| --- | --- | --- |
| `README.md` | Short front door, guiding question, top-level directory map, and pointers to active work. | Detailed logs, long essays, or per-experiment metrics. |
| `journal/` | **Short dated notes** (`YYYY-MM-DD-short-topic.md`, ~150–500 words) recording what changed our mind, dead ends, comparisons, and open questions. | Giant transcripts, raw tool dumps, or full reference manuals. |
| `01-foundations/` | Math, logic, type theory, PL/distributed-systems paper notes, and small Lean 4 / proof exercises. | Heavy multi-file application prototypes. |
| `02-studies/` | Comparative reference docs (starting with `systems-and-languages.md`) and, when a hands-on probe earns it, one focused subfolder per system (`02-studies/erlang-otp/`, `02-studies/rust-verus/`, etc.) with a short `README.md` and runnable code. | Unverified claims copied from marketing pages without checking primary docs or running code. |
| `03-bench/` | Implementations of the shared benchmark problem across different stacks (`03-bench/<stack>/`) plus the maintainability stress tests (refactor, requirement change, live upgrade, sloppy-agent PR). | Toy hello-world snippets unrelated to the benchmark. |
| `04-designs/` | Prototype core calculi, type/effect checkers, compiler passes, or extension-layer experiments — created **only** once concrete evidence from `02-studies/` and `03-bench/` justifies them. | Premature "everything languages" built before testing existing systems. |

## 2. Journal habit (strongly encouraged)

Whenever a study, proof attempt, paper reading, or benchmark produces a concrete insight — especially when something **fails**, surprises us, or falsifies an assumption — write a short dated entry in `journal/YYYY-MM-DD-<slug>.md`:
- Keep entries concise (~150–500 words): *what we tried, what actually happened, what changed our mind, what's open*.
- Prefer plain, sober, colleague-over-coffee prose (no hype, no buzzwords).
- Link directly to the code, proof, or paper in the repo rather than pasting large excerpts.

## 3. Protecting human CS & math fluency

A core goal of `gamma` is rebuilding Miguel’s own fluency in mathematics, logic, type systems, and formal verification — not merely delegating everything to agents.
- **Do not overwrite or silently "finish" hand-worked files in `01-foundations/`** unless explicitly asked. Prefer hints, counterexamples, or small side-by-side lemmas when reviewing hand-written proofs.
- When proving properties in `02-studies/`, `03-bench/`, or `04-designs/`, keep **theorem statements, invariants, and environmental assumptions** small, readable, and clearly separated from proof boilerplate so Miguel can audit the contract directly.

## 4. Verification & anti-self-deception hygiene

- **Separate observed facts from unverified notes.** Clearly label whether a code example or claim was actually compiled/verified locally vs. written as an illustrative sketch from documentation.
- **Never weaken a contract, invariant, or test silently** to make a check pass. If a spec contradicts reality, record the discrepancy explicitly.
- **Audit proofs mechanically:** Zero `sorry` / `assume` / `{:axiom}` / `native_decide` escapes unless explicitly documented in an assumptions section (for Lean: verify `#print axioms`; for Dafny: run `dafny audit`).
- **Pair checks with mutation tests:** When building a simulator, model check, or proof suite in `03-bench/` or `04-designs/`, plant deliberate 1-line bugs to prove the check actually catches violations.
- **Keep external binaries out of git:** Put local jars/compilers in `tools/` (gitignored) and use relative paths or env-var overrides (`PI_ROOT`, `TLC_JAR`, etc.) — never hardcode `/Users/...` paths in committed scripts or docs.

## 5. Maintenance & git discipline

- Keep `README.md` and subfolder `README.md` indexes accurate whenever adding a new study, benchmark, or design folder.
- Every runnable subfolder under `02-studies/`, `03-bench/`, or `04-designs/` must have a short `README.md` stating what question it tests, prerequisites, and exact commands to re-run it.
- Verify links and run builds/tests before committing, then push directly to `origin/main` so Miguel can review on GitHub and iterate.
