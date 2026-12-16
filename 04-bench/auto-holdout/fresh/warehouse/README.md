# Warehouse cycle counts

The scheduler opens one sheet per bin. Each scanner supplies an authenticated badge, a bin barcode and a count. The inventory service appends every accepted request to a journal. A second post would book a second adjustment.

- Two different people must report the same quantity for the assigned bin. Zero is a valid count. A scan of another bin or a repeat by the first person cannot approve a post or extend the five-minute window.
- The second reading must arrive strictly before expiry, including when a timer is overdue. Disagreement or expiry sends the sheet to review. Cancellation is effective until the readings match.
- After a match, queue a single post with the original sheet, bin and agreed quantity. Ignore new scans and cancellations. Show the quantity in v1 only after acceptance. Rejection, a lost reply or a crash with an unresolved write requires manual review. Never resend the adjustment.

The controls leave the original intact, use the matching scanner's values, reverse the clock comparison or extract the scan filter. An optional change pages a lead on disagreement. The page is advisory and has no effect on the journal.

With Node 24 and `@gamma/runtime` available, check and build each complete source exported by `variants.mjs`. Pass the imported TypeScript module and a scratch directory to `replay(mod, dir)` from `oracle.mjs`. It uses a controlled clock and separate SQLite files for worker and inventory. It compares v1 and actual journal entries against the input schedule, without reading private machine states or variant metadata.
