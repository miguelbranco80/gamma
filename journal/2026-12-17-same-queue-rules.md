# How many requests can stay live?

17 December 2026

The returns example always starts two requests. Time out the second and the handler can leave two attempts for the first. A count of two would miss that surprise. Yet the count answers a useful separate question about the maximum amount of outstanding work.

[Review now keeps both answers](../04-bench/parallel-replies/README.md#does-every-start-have-the-same-queue-rules). The old exploration records ordered request bodies for one start. A separate source check looks at every path through each handler, without assuming the branches taken in that example. If they agree on where the machine goes, whether it re-enters and how many writes it queues, we can follow positions for every successful start. That includes any number of retries.

I checked the resulting nine choices for returns against 24 concrete reply choices, and eighteen for crates against 87. Tests cover equal arguments, both timeout positions in SQLite, an ignored reply leaving no work, and an entry that raises the maximum above the launch count. Deleting the unsampled side of a branch broke the check, as intended.

There is still a distinction between the second slot and the second loan. To name the loan after an arbitrary succession of retries we need to carry the origins of the arguments through the same graph. A queue bound alone cannot say which job the recipient handled.
