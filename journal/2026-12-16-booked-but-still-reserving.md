# Booked, but still reserving

16 December 2026

The ordinary upgrade sample missed a new rule about one room. Structural compatibility still passed. The [targeted restart](../04-bench/automatic/upgrade-guards/README.md#can-the-old-machine-really-send-that-value) asked the previous version to request that room. Its original database opened normally. The candidate rejected the stored request, both before and after the worker had claimed it.

A reply can fail later. We let the new service open the old ticket and act on a saved reservation command. The [public API test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/upgrade-guards/history.test.mjs) uses the room example’s own adapter. Both calendars recorded Ada’s booking. Only the previous service accepted the confirmation. The candidate still said it was reserving a room the customer already had.

The CLI now reports the old and new outcome when it can produce the same saved exchange twice. It checks the original context, attempt and generation, verifies the old response worked, and confirms that the candidate rolled back the rejection. The automatic reply is a hypothetical adapter input. Running the supplied adapter gave us a separate piece of evidence here. A different control changes the accepted set for values the old machine never sends in the search. That remains a question for review.
