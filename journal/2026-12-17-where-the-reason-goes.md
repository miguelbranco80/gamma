# Did the job ID replace the reason?

17 December 2026

A cancellation that returns no value can still be one alternative of a type carrying a large receipt. The old test rejected the whole type. That left questions about cancellation open even where the selected result was a fixed tag.

We now check the declared fields for every alternative and require exactly one active tag. A payload on the selected arm must be a complete copy of one known value. A proposed equation for a different source fails, as does an omitted field on an inactive arm. The [SQLite control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#does-the-reason-survive-cancellation) changes the stored reason while leaving the cancellation request intact.

My first change tried to read the job ID after moving the linear job. The existing checker rejected it. Taking the ID beforehand made a valid program that could still store the wrong reason. The new analysis spells out which string it stores. The linear rule and the field equation answer different questions.

Four additional handlers now have complete examples. Six remain across the 50 programs. Three occur in tasks linked to a Writer. Three can issue two calls from one handler.
