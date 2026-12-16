# Three strings broke a two-value bound

16 December 2026

I asked for a concrete run that contradicted a new automatic bound. The smallest example was `type String = Bool`. A machine accepted a string, queued it, waited for an answer and then accepted another. The protocol decoder treated each input as a built-in string. The new [counter](../compiler/src/verify/forward/payloads/wire.rs) resolved the alias and announced at most two different requests.

The [test](../04-bench/automatic/recipient.test.mjs) supplied A, B and C to SQLite. All three values reached the command. The error preceded any reasoning about remote services. Even a perfect recipient that remembered every distinct request could commit three times.

I chose one meaning for each built-in. A user alias, record or variant can no longer take a built-in name, including in an imported library. This rejects some previously accepted source. Its meaning already differed across the checker, generated protocol and analysis. Ordinary named aliases such as `type CustomerId = String` still work.

The [name tests](../compiler/src/ambiguity/names.rs) cover twelve built-ins and three kinds of declaration. The counter independently treats primitive strings and numbers as having no useful small limit. With the misleading alias removed, the same running example has no finite request limit established by this analysis.
