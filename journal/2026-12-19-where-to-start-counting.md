# Where to start counting

19 December 2026

A review of the design turned up a circularity that was easy to overlook. Start a separate payment history for every bank key and ask whether any history contains two debits. If the program changes the key on a retry, the checker can split the original order into two histories and find no problem in either one.

The [observation rules](../03-designs/verification-core/observers.md) therefore identify where each binding comes from. Trace an order from independent admission, keep the issued occurrences and delivery identities, and compare them with actual ledger changes. For the five-command limit in a fresh instance a much smaller observer is enough. Its counter can saturate at six, provided the sixth command remains possible.

Writer uses the same interface with a queue of ticket identities. It can track whether the returned answer belonged to the head even if the worker has already advanced its own cursor.

Partial observations are a separate issue. Some logs fit two different pasts. Others cannot determine a future outcome yet. The reviewer needs to know which problem applies before deciding whether to inspect another store, wait for a receipt or change a protocol.
