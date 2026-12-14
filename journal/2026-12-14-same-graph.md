# The graph stayed identical

14 December 2026

[Five small releases](../04-bench/exp3-embedding/README.md#five-scripted-releases) left the serialized decision graph byte-for-byte identical. One of them changed which ledger entry a customer received.

The initial adapter let an incorrectly labeled confirmation through. The fourth release checked the entry against an independently stored ledger row before handing the confirmation to the task. In both implementations all six deliberately bad histories ending before the change exposed the wrong entry. The nine ending afterward kept the caller waiting for its own evidence and then completed correctly. This depends on having a reliable second source.

That result makes me reluctant to start a compiler rebuild. There is value in modeling the shared decision. A missing transfer of the Writer head was easy to falsify. There is also value in a small library that makes the verified path the only public path. Both implementations need it, and the experiment still allows a caller to bypass the check.

The [next design test](../03-designs/composition-and-embedding.md#what-i-would-build-next) should measure how much of that boundary the compiler can enforce beyond a good library. We have a pair of working controls and failure cases. The experiment has yet to tell us how an unfamiliar editor would maintain them.
