# A reply across a release

19 December 2026

We have a useful [comparison of fresh programs](../compiler/README.md#checking-equivalent-decisions) and separate checks on shapes and migration. The [new design](../03-designs/verification-core/changes.md) puts the update in the same history as pending work.

Consider a Writer batch with Ann answered and Bob waiting. A caller migration renames a saved authorization. Reconstructing a task that can make a fresh payment is insufficient. The existing operation, posting, queue position, answer already published to Ann and read for Bob all have to survive. A late reply still belongs to the original request.

I also separated two questions about the order of answers. A requirement that every schedule give the same result compares all pairs. A requirement that a new implementation stay within the legal behavior of the previous release needs a matching old behavior for each new behavior. Two identical releases can produce different legal schedules. Comparing two arbitrarily selected executions for equality would call that a regression.

The [earlier reading](../02-studies/evolution-and-identity.md) on client-oriented updates was useful here. I would keep old policies active through the upgrade, and only then ask which obligations a new policy deliberately changes.
