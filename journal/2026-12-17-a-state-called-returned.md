# Is a state called Returned a public result?

17 December 2026

I changed a stored string from `"blue"` to `"red"`. The program
has one public view. Both versions show `"waiting"` before the
caller confirms and `"done"` afterwards. Gamma reported a changed
result and printed both private values.

The [smallest example](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/public-result.test.mjs)
uses a machine whose last state is called `Returned`. Several replay
paths used that spelling to recognize a task. A task really does return
a value, even with a constant public view. The compiler already knows
which kind of declaration it lowered. It now passes that fact to the
generated machine. One function selects the terminal result for decision
comparisons, saved snapshots, reordered replies, request counts and
receipt observations.

The [comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#is-returned-a-public-result)
now leaves this pair unverified. Changing the actual task result,
returning the note in the view or removing the view each reports the
changed value. I checked the private state too. It still contains the
note, and callers using lower-level state access can still tell.

Fresh decision equivalence is a stronger claim than matching on one
view. Getting rid of a false alarm gives no reason to grant that proof.
