# A receipt index can skip jobs

19 December 2026

Consider a stored write, a held edit and another stored write. Storage sees two writes. The session has three jobs. Both orders are real, and the person maintaining Writer needs to know which one a failure refers to.

The [Pi design](../03-designs/verification-core/pi-writer.md) follows those positions through the proof. A refusal at the second write leaves the intervening held edit on the successful side. A rejection of the whole call after the first receipt can block that same edit. The two storage prefixes look identical. The outcome of the call changes the failure boundary.

There are two reusable arguments here. Filtering preserves the identities of exactly the stored subsequence. Then a loop over the original jobs can be checked against independent rules for each position. This second argument includes read values when reads are part of the claim. An induction over an arbitrary sequence would cover shapes that the earlier five-position model missed.

Publication can still fail after the pure function has returned. Keep the host, observable updates and session failure in the temporal model. In particular the first affected job can be absent because another failure already decided the session. This puts a plain nonempty-list check beside a scheduling question.

Dynamic ownership remains a language or runtime interface decision. This design does not add collection syntax.
