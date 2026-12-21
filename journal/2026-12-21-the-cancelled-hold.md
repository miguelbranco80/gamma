# The cancelled hold

The first check for a second answer gave an encouraging zero. Once we specified shipments, there was only one way to split the counts between available and fulfilled with the tickets held fixed. That last qualification mattered. A cancellation could save the old ticket and the old available count together. The reply still said Cancelled.

I [tried exactly that edit](../04-bench/exp17-computation/strength.md#can-we-fix-stock-without-specifying-every-answer). The original proof with shipment and protection of the other desk passed. The next customer could no longer buy the item.

The more useful question turned out to be whether two implementations could ever disagree on inventory while receiving the same requests. We can let them disagree on their last answer even before the first event. With a rule for each way a ticket may change, Dafny proved agreement on both counts and both tickets throughout arbitrary finite input sequences.

That proof survived Conflict becoming Duplicate. If this difference makes a customer retry, the two executions could now have different requests. It takes a separate argument to say what the customer will do. I would put the words “same requests” in any review that reports the result.
