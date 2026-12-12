# AGENTS.md — Working Rules for `gamma`

This repository is a long-lived CS, programming-languages, and systems-verification lab owned by Miguel Branco. Follow the directory map and run through the **Pre-Commit Checklist** before every commit so the repo stays sharp, legible, and free of clutter.

---

## 1. Where everything goes

| Directory | Put here | Do NOT put here |
| --- | --- | --- |
| `README.md` | Short front door, guiding question, directory map, quickstart, pointers to active docs. | Detailed logs, long essays, stale links. |
| `QUICKSTART.md` | Isolated concept-by-concept syntax & semantics guide for **implemented** `.gamma` features only. | Unimplemented wishes, runtime internals, or giant end-to-end examples. |
| `ISSUES.md` | Living checklist of open compiler, language, verification, and runtime gaps as discovered. | Closed brainstorming or completed task transcripts. |
| `compiler/` | Standalone Rust crate & `@gamma/cli` (`gamma check \| build \| tla`). | Benchmark fixtures, apps, or runtime DB code. |
| `runtime/` | Standalone `@gamma/runtime` transactional-outbox SQLite runner package. | Compiler internals or benchmark apps. |
| `journal/` | Short dated notes (`YYYY-MM-DD-slug.md`, ~150–400 words) on what changed our mind, bugs caught, dead ends, and open questions. | Giant transcripts, raw tool dumps, full manuals. |
| `01-foundations/` | Hand-worked math, logic, type theory, paper notes, small Lean 4 / proof exercises. | Heavy multi-file prototypes or agent-overwritten exercises. |
| `02-studies/` | **Strictly descriptive** comparative reference docs and focused hands-on probes (`02-studies/<system>/` with `README.md` + runnable code). | Roadmap/next-step plans, marketing claims copied without checking primary docs. |
| `03-designs/` | Active architectural thesis, current candidate guides, core calculi, and design specifications. | Superseded old drafts, abandoned sketches, or unindexed leftovers. |
| `04-bench/` | Isolated experiments & host apps (`04-bench/expN-.../`) consuming `gamma` CLI + `@gamma/runtime` cleanly. | Embedded compiler/runtime source copies or duplicate top-level example trees. |

---

## 2. Pre-Commit Checklist (Verify Every Item Before Committing)

### Repo hygiene & zero leftovers
- [ ] **No superseded drafts or leftover files:** Delete old drafts, replaced specs, scratch outputs, and dead files instead of leaving them around "for history" — git history preserves them.
- [ ] **Review active files for staleness:** Check whether this change makes any sibling doc, section count, table row, or `README.md` bullet outdated, and update or remove it in the same commit.
- [ ] **`QUICKSTART.md` in sync with the compiler:** Whenever adding, changing, or removing `.gamma` syntax, keywords, types, or static checks in `compiler/`, update `QUICKSTART.md` in the same commit — keeping it strictly implemented features only, short isolated concepts, and zero giant examples.
- [ ] **Open issues tracked:** Log newly discovered compiler, language, verification, or runtime gaps in `ISSUES.md` as you find them, and check them off (with commit hash) when fixed.
- [ ] **Indexes updated:** Keep root `README.md` and relevant subfolder `README.md` indexes accurate whenever adding, renaming, or deleting a doc or runnable folder.
- [ ] **Runnable folders documented:** Every runnable package or experiment (`compiler/`, `runtime/`, `02-studies/`, `04-bench/`) has a clear `README.md` stating what it does, prerequisites, and exact copy-paste commands to build, test, and run.
- [ ] **No absolute paths or binaries committed:** Downloaded jars/compilers stay in gitignored `tools/`; committed scripts and docs use relative paths or env-var overrides (`PI_ROOT`, `TLC_JAR`, etc.), never hardcoded `/Users/...` paths.

### Journal & prose discipline
- [ ] **Journaled real shifts:** If a review, study, proof attempt, or experiment surfaced a real bug, dead end, or decision shift, record a concise dated entry (`journal/YYYY-MM-DD-slug.md`, ~150–400 words, linking to files instead of pasting walls of text).
- [ ] **Plain, sober prose:** Colleague-over-coffee tone; explain non-obvious terms plainly; avoid hype, filler, and on-the-fly jargon creep.
- [ ] **`02-studies/` stays descriptive:** Zero roadmap or "what we will build next" paragraphs inside `02-studies/`.

### Protecting human CS & math fluency
- [ ] **`01-foundations/` untouched unless asked:** Never overwrite or silently finish hand-worked exercises in `01-foundations/`; prefer hints, counterexamples, or small side-by-side lemmas.
- [ ] **Auditable contracts:** Keep theorem statements, invariants, and environmental assumptions short, explicit, and clearly separated from proof or test boilerplate.

### Verification & anti-self-deception
- [ ] **Facts vs. sketches clearly labeled:** State explicitly whether code/claims were compiled and verified locally vs. written as illustrative pre-implementation sketches.
- [ ] **No silent contract weakening:** Never loosen an invariant, assumption, or test just to make a check pass; document discrepancies explicitly.
- [ ] **Proofs audited mechanically:** Zero `sorry` / `assume` / `{:axiom}` / `native_decide` escapes unless explicitly listed in assumptions (verify `#print axioms` in Lean; run `dafny audit` in Dafny).
- [ ] **Independent oracles & mutation gates:** Do not rely solely on a simulator generated from the same IR as the code under test; pair checks with independently written trace expectations and 1-line mutations in both application logic **and** host/DB adapters.

### Final verification & push
- [ ] **Links, anchors, and builds checked:** Verify all internal markdown links and section anchors resolve cleanly, and run relevant builds/tests.
- [ ] **Commit and push directly to `origin/main`:** Once verified, commit with a concise message and push to `origin/main` so Miguel can review on GitHub and iterate.
