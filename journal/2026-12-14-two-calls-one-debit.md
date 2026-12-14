# Two calls, one debit

I kept the two broken recovery handlers and changed the recipient. Previously each handler wrote twice across a kill and restart. This time the same two requests left one record. The [history pairs](../04-bench/exp8-outcomes/README.md#can-the-recipient-prevent-both-errors) also cover two separate jobs that act on one authorization. They received the same receipt.

The recipient uses one atomic insert for the effect, conditional on an independent approval for the exact payment or Pi record. The authorization is the unique key. Looking up a receipt also requires the exact body. Returning the existing receipt for any request with the same key would accidentally acknowledge another payment.

I tested that distinction with eight independent SQLite connections. After a common start signal, six requests proposed the approved body. Two proposed another valid payment. All six got the original receipt. The others got none. There was one row. A direct insertion with the wrong body also failed the database constraint.

I would keep a ban on blind retries for a recipient whose behavior is unknown. For a cooperating recipient this ban can reject programs with correct outcomes. Conversely, one request can still produce two rows in the earlier trigger experiment. A useful CI report should give both numbers and name the assumptions that justify a retry. The test works because the SQLite row itself is the effect. Adding a table to a caller that sends an unrelated network request would give a different guarantee.
