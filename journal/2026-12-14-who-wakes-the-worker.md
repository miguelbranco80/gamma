# Who wakes the worker?

I thought the [Pi scheduler result](2026-12-14-pi-inside-a-tool.md) might justify a language feature. The next test was to leave a Gamma worker alive. Its own store already knew when work was due. The managed client could go quiet after a thrown adapter, or wait for an unrelated call while another reply had made work runnable.

I tried [writing more Gamma](../04-bench/exp7-pi/driver/README.md#can-application-code-fix-a-missed-alarm) first. Checking the saved deadline in the handler kept a late answer from winning. It could do nothing until an answer arrived. A host that checked after claims and committed transitions handled all three cases with the original programs.

The tempting change was to ship those notifications. Then I shortened the lease while a write was still running. The prototype checked for a receipt too soon. The write succeeded after the machine had already sent it to review. A lease can expire while the original caller is perfectly healthy.

I would work on the runtime first. Derive advice and execution from the same work selection, track live attempts and make alarm delivery an explicit host duty. Keep the business consequence of uncertainty in Gamma. The [timer mutation](../04-bench/exp7-pi/driver/eligibility.mjs) showed why the expected deadline still needs an independent test. Both paths can agree on the wrong answer.

Both generated progress checks passed. A [small host model](../04-bench/exp7-pi/driver/Host.tla) found two ways to wait forever. I want CI to tell an author whose continued cooperation a progress claim requires.
