# Did anyone cast the vote in the outbox?

17 December 2026

The [depot](../04-bench/depot/README.md#did-these-values-travel-together) has a useful trap. The badge belongs to somebody who counted. The number is a count somebody reported. Taken together they can describe a vote nobody cast.

The new [check](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#did-anyone-cast-that-vote) uses the declared record layout and the executable exit. It tries the outgoing fields of the right type, requires a unique mapping for each member, then checks whether one present record supplies a match for every member at once. In the original it can show both possible witnesses. In the changed filing SQLite saves counts of zero and two, then queues two against the first person's badge.

I also tried using the samples alone. In the [inventory control](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/event-records.test.mjs) two unrelated arguments deliberately agree with plausible sources on every request. The universal column checks eliminate both. The two programs produce the same number of requests across 540 histories. Only the edited program combines unrelated values, 36 times. Corrupting storage or the request during the check also removes the conclusion.

The mixture leads the short report. It leaves the verdict at `ANALYZED` because some programs deliberately combine fields. The depot brief supplies the rule. Thirteen other departures from that brief still have perfectly consistent pairs. A clean result here cannot stand in for the other questions.
