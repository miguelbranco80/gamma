# Studies & References (`02-studies/`)

Comparative notes and hands-on probes of languages, type systems, runtimes, and verification tools that tackle long-term software maintainability in different ways.

- [What does a correct implementation leave undecided?](specification-strength.md) compares uniqueness, specification testing, invariant preservation and the role of external choices.
- [What counts as the same answer?](computation.md) compares search contracts, multiplicity, representation invariants and termination in Dafny, Verus, F*, Liquid Haskell and Why3.
- [What did Writer promise each caller?](writer-observations.md) compares the pinned Pi failures, concurrent histories, detectable recovery and three distinct Gamma experiments.
- [When can we forget a crash?](reusable-recovery-proofs.md) compares the traces preserved by recovery proofs, the lifetime of a retry and what a test can observe.
- [Which part of a verifier can a solver supply?](verifying-translations-and-loops.md) compares how verification conditions, invariant search, counterexample refinement and translation validation divide the work.
- [Where does an automatic check get its question?](automatic-verification.md) compares default event rules, inferred facts, paired executions, previous releases, trace validation, retry semantics and commit protocols.
- [Does a formatter preserve both arguments?](word-equations/README.md) compares symbolic copies, concatenation and guarded equality in five Z3 queries.
- [What can a finite check see?](verification-coverage.md) distinguishes a quiet service from a finished one, timed eligibility from event order and representative inputs from a proof. It also covers finite counter domains, fair loops and [when extra observations preserve behavior](verification-coverage.md#can-recording-a-history-change-a-behavior).
- [Evaluating maintenance](evaluating-maintenance.md) compares human maintenance experiments, cumulative agent tasks and inherited failures.
- [Which safety claims does the evidence support?](what-the-evidence-covers.md) compares findings about event handling, recovery, ownership, verified functions and successive agent edits.
- [Authorization and linear types](authorization-and-linear-types.md) examines dependent pairs, one-use resources and the limits of permission to charge.
- [Protocols, recovery and progress](protocols-recovery-and-progress.md) compares Disel, Perennial, Grove, TLA+ and Anvil through their proof obligations and assumptions.
- [What survives a software update?](evolution-and-identity.md) compares workflow migration, client-oriented update specifications, resource and request identity, and ways to test specifications.
- **[systems-and-languages.md](systems-and-languages.md)** — single comparative map of what each language or system contributes (and where it leaks), with concrete illustrative examples.
- **[execution-models.md](execution-models.md)** — descriptive comparison of seven control-flow and execution models for stateful, concurrent, and durable systems (flat FSM, direct `await`, Harel Statecharts + P/`gen_statem`, Esterel/Céu synchronous concurrency, algebraic effects/continuations, choreographies/MPST, and guarded relational rules).

When we begin running real code or proofs for a specific system, give it its own focused subfolder here (e.g. `02-studies/erlang-otp/`, `02-studies/rust-verus/`, `02-studies/ocaml-oxcaml/`, `02-studies/lean4-veil/`) with a short `README.md` and reproducible commands.
