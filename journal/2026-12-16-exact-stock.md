# When one ream ought to be enough

16 December 2026

Another author built a [print desk](../04-bench/auto-holdout/measure/README.md) without seeing the verification work. A three-page duplex booklet uses two sheets. Every copy starts on a new sheet. A report with no stock count should leave the original alarm alone. Enough stock should release the job.

We saved the blinded results for two verifier versions before opening the example. Ten versions of the program appeared individually and beside the original. The independent [SQLite exercise](../04-bench/auto-holdout/measure/oracle.mjs) checked 150 histories. Both frozen verifiers accepted the equivalent rounding formula and showed the intended restocking change. The older one found differences for four of the seven faults. The newer one found six.

I liked the example the solver chose. It printed 253 copies of a three-page booklet. Both jobs finished successfully. The old slip asked for two reams and the new one asked for one. Nobody had supplied that input or a rule about paper.

The miss matters just as much. A change from `<` to `<=` refused a report with exactly enough stock. We could model arithmetic, but forgot the value the moment it was wrapped in `Some`. That is a gap in how we analyze a language feature Gamma already has. Attempts to close it from here on are informed by this test.
