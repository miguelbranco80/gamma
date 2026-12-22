# The same Gamma rows, two different recipients

16 December 2026

The first [recovery search](../compiler/README.md#testing-process-failure) could reach the full payout's approval screen but never reached the bank. We reused the equality hints from release comparisons to try more typed caller inputs. The child processes selected for interruption use ordinary generated decisions with their runtime rules. The bank now gets a turn.

A worker can die just before or just after a separate recipient commits a write. The Gamma database can be identical in those two cases. The small introductory payout checks with the bank and can choose review. The larger one also checks, but a timeout in that check allows another payment attempt. It is enough for the recipient to be unavailable. We saw two writes in an append-only table and one under exact-request deduplication.

Initially the search merged a negative reply and a timeout because both led to the same retry state. Retaining the distinction matters. A negative answer after a commit may contradict a service's guarantees. A timeout does not need to contradict them.

The [reproducible run](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#restarting-the-program) killed 167 disposable processes. The experiment uses synthetic services. A retry may be intentional and two different requests can still concern one logical operation. No external system was contacted.
