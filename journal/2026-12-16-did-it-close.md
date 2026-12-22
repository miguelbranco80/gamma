# Did that branch actually close the job?

16 December 2026

The first version of the job comparison looked at a saved field just before the answer arrived. That works when the handler unconditionally closes exactly that field. A conditional can have the same state, the same answer and two different jobs in scope. The program may keep the job, create another handle or close it only when the values match.

Unkeyed closes normally disappear after checking. [The private review build](../compiler/src/codegen_ts.rs) now records the actual value at the close. The program itself needs no edits. We generate ordinary and observed versions together. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/release-witness.mjs) checks both databases after each delivery. An instrument that changes the work, even an internal attempt number, invalidates the observation.

The negative controls include a dead branch, an equality test that only closes matching values, a binding that hides a starting input, and a rejecting answer guard. In the existing matrix all 72 mismatches still reproduced. The 24 matching controls stayed clear.

The compiler can sometimes prove a correspondence from the source. Only a stated key makes it mandatory for future code. An observed difference is a question about which identity should have mattered.
