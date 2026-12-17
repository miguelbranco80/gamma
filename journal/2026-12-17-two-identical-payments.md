# Who lost the cent when the requests were identical?

17 December 2026

Two callers each ask for 4,200 cents with the same payment ID.
Both workers call their first attempt number one. B commits first.
A commits, then loses its reply. Neither request data nor arrival
order can tell an observer which record belongs to A.

The [test](../04-bench/delivery-audit/README.md#can-two-callers-share-a-recipient)
binds each caller to an operation before dispatch. The recipient
stores that key and a unique receipt with the effect. We read committed
rows over a new connection. Adding one cent to A now leaves B alone
and shows exactly which copy differed. A second application required
a stamp on the phone record before we could say even that much.

A retry issued two adapter calls. The bank saved one debit while it
remembered the key and two after losing it. A lookup that returned
B's receipt for A passed the amount comparison. The independent
outcome rule caught the wrong result.

Deleting the highest numbered bank row also let SQLite reuse a
receipt for a different operation. The observer declines to attribute
a reused receipt. We made it decline the whole snapshot if an older
effect disappeared or changed. A trustworthy complete record is still
an assumption. Nothing in the two snapshots would reveal a new debit
that appeared and disappeared in between them.
