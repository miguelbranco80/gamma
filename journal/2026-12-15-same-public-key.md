# A name at the host boundary

Calling a pure helper with arguments `a_b` and `aB` now preserves both. That works because its callers pass the arguments by position. A record does cross a boundary by name. I constructed a pair with `saved_id = "first"` and `savedId = "second"`. The generated function returned a one-field object containing only `"second"`.

The [name check](../compiler/src/ambiguity/names.rs) compares keys within each shape. It uses the same conversion as the TypeScript boundary and reports both declarations. Two different records can keep their own spellings. A service with two methods that would generate the same call also fails. The checks run before code generation and model export. I compared all 26 tracked Gamma sources against the previous compiler. No previously accepted program was rejected.

A related test called a pure parameter `now`. Its return expression became a reference to the decision clock, which does not even exist inside a pure helper. The [checker](../compiler/src/checker.rs) now reserves `now` for that clock. An ordinary field can still be named `now`. These restrictions keep the source names used by a reader and the ones used by later verification passes aligned.
