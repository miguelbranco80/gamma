# Who vouches for the answer?

18 December 2026

The file archive kept its three outgoing promises. I changed two checks to compare the returned digest with itself. Both a direct upload reply and the fallback lookup then took a file with digest `input-0` to `Archived` on a simulated `input-1` answer. The [release comparison](../04-bench/automatic/upgrade-guards/README.md#would-the-older-release-accept-that-answer) now asks about each reply requirement separately and demands a committed example before reporting a refusal.

On four programs, removing all contracts let seven of eight earlier reply predicates fail in real runs with simulated services. The exception was Payout. Its Writer compared both the operation and the posting before answering. SQLite checked the subject against the originally queued item. Relaxing the posting comparison in the Writer and caller together let the wrong posting through.

I then kept every check intact and made the simulated receipt name an absent ledger entry. The caller reached `Paid`. In the [same experiment](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/prior-replies.test.mjs), a host that actually looked up the entry rejected the receipt. The Writer remained waiting, the caller had no answer and the claim was still dispatched. Putting the entry back let both advance.

The first comparison asks whether Gamma can establish who an answer belongs to. The second needs knowledge of what the recipient did. Treating the first as evidence of the second would have hidden the failed lookup.
