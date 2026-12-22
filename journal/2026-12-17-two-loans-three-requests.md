# Why did a second loan get sent twice?

17 December 2026

One of the 191 archived programs still lacked a general model. It sends two returns to the same desk. A receipt for request 2 can close the loan associated with request 1. Re-entry cancels 1 and queues request 3 with the same arguments as 2. All three calls can reach the adapter. The application eventually says “All clear”.

A comparison of strings could miss this entirely. We ran a version with equal codes. The [replay](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/ownership-dispatch.mjs) follows the handle through the saved slot across commits. A variant with a helper preserved it. Reconstructing an equal record removed the conclusion. A separate test added a label to each loan, returned 2 before 1 and observed the sequence of closes via the application's own notifications.

Splitting the operation into lanes exposed an additional check. Two source lines could issue request 3. A single earlier sample had validated only one of them. Deleting the other line from the proof now conflicts with the independently reached issuance. An altered handoff or a database change on the late reply also fails the check.

The [example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-if-both-loans-look-identical) describes one execution. `E0804` stays visible. Even complete information about local cancellation cannot tell us whether the desk applied a return.
