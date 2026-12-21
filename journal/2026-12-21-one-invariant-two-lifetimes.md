# One invariant, two lifetimes

The earlier design already had pure functions and durable decisions. The [computation trial](../04-bench/exp17-computation/README.md) changed what I think a reader should see when opening either one.

In binary search, everything before the lower boundary is too small. When the boundaries meet that fact and the corresponding fact on the right give the answer. A change that stops shrinking the interval can preserve both facts forever. For the warehouse, preserving the stock equation forever is exactly the point. Asking for a decreasing measure on every reservation would make no sense.

The [three proposed programs](../03-designs/writing-gamma.md) put the same word, invariant, at both boundaries. They keep the progress questions separate. The warehouse also needs a way to say what the caller heard. An equation that accounts for every unit says very little about which order got cancelled.

For Payout I kept the timer check where the code actually makes it. The model must permit a sixth command if the earlier limit check disappears. Adding the desired bound to the generated retry guard would erase the example a reviewer most needs.

This is a design decision. We have yet to connect indexed local iteration, the exact machine decision and the proposed claims in one compiler path.
