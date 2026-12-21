# Verified twice, still for sale

I changed one warehouse assignment. Fulfilment now returns the item to available stock while the ticket correctly says Fulfilled. The original and the edit passed the same 24 Dafny tasks, including the proposed Busy and stale cancellation rules. The [SQLite replay](../04-bench/exp17-computation/review.md#2-a-shipment-that-restocks-the-shelf) let a second desk hold the only item after the first desk had shipped it.

For Payout I changed defer to ignore. A payment was still possible, the ceiling still held and all five witnesses replayed. With two successful check replies and one valid approval, the new version paid in only two of six orderings. The old two-file review caught both changes. Keep it.

Then the old comparison ran out of answers. It could not compare a pair of machines carrying a recursive sequence of bin capacities. A search followed by a debit can leave exactly the right quantities in the wrong order for the next search. A proof of preservation across the next call caught the error.

The [three experiments](../04-bench/exp17-computation/review.md) made me separate two questions. Can the next decision rely on what this one leaves behind? And how different can the caller's experience be while every stated promise still holds? I would ask both before calling a rewrite safe.
