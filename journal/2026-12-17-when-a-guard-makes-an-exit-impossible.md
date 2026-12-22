# When a guard makes an exit impossible

17 December 2026

A ticket desk accepts replies for the serial on its request.
A second check in the handler compares that serial to the one at
launch. Reversing this comparison used to leave one case without
a replay. That looked much like a search that ran out of time.

The [second pass](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/remote-admission.mjs)
now asks whether the exit is possible for typed input and then
asks again with the actual rule. It considers every possible
source of the request, including a retry. Each surviving exit
still needs a committed example. An observed commit that
disagrees with the exclusion takes precedence.

The [counterexamples](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/remote-admission.test.mjs)
include two exits on one line going to the same tag, a reclaimed
read, and a lab retry that sends a different lot. In the latter
case all three exits remain possible. In another example a later
lookup can reach the very state that one reply cannot.

All 371 explicit remote handlers in the existing inventory still
have checked decisions. The gain is on guarded examples. The
explanation is deliberately local. A developer can write a
defensive check or accidentally reverse it. Both can make an
exit impossible.
