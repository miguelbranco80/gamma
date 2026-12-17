# Can a rewrite preserve a helper’s choice of witness?

17 December 2026

The first [parts depot comparison](../04-bench/depot/README.md#what-changed-against-the-previous-implementation) left two matching programs unverified. Naming the saved stock record before reading its fields was enough to lose one proof. Swapping the arms of an equality test inside a helper returning a tagged value lost another.

The [proof pass](../compiler/src/refine/normalize.rs) can now substitute a validated record path beneath a field in an adjacent use. It stops at another binding. The [helper pass](../compiler/src/refine/normalize/predicates.rs) handles a negated test by exchanging its arms. It keeps the operand order and the first possible failure. The executable programs are unchanged.

I ran the refinement gate and the [nested result matrix](../04-bench/automatic/refine-structured-matrix.mjs). All 143 tests passed. The matrix covered 44 pairs at 1,458 inputs apiece. Rust had 88 passes and two ignored tests. A separate parcel experiment ran 1,600 SQLite histories over 160 variants. All 32 matching variants proved both ways. None of the 128 with actual differences received a proof.

On depot, `refine` proved 12 matching directions. It left the 28 changed directions unverified. The broader `review` found the behavior changes. We retained the asymmetric upgrade result when removing a handler. One older test expected a solver obligation for a case the structural check now settles. A distinct equivalent expression keeps the solver control live.
