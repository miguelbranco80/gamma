# Two numbers for the same word

18 December 2026

The attempt to break the lock comparison unearthed another problem. When the lock checked for a reserved code before deciding which lookup to use, the public proof disappeared. The guard itself still passed the source check.

In the ordinary decision plan, “reserved” was the only string and became 0. In the plan with public expressions, the three words shown on the display came first. “reserved” became 3. Both scripts encoded the same decision correctly. Requiring identical script hashes rejected a useful check. Pointing to the first script unconditionally would have presented evidence about a different translation.

We now save the [extra guard and assignment certificates](../04-bench/automatic/receipt-study/README.md#which-proof-used-this-string) only when their contents differ. The receipt proof checks the exact view plan. Identical scripts still share an archive. The example with a reserved code and a second example with opposite answers both regained their public comparisons.

The regression gives staff a special pass and sends a fixed lane. Both kinds of certificate change. Replacing either with the ordinary file suppresses the conclusion. Repeating the analysis in memory succeeds as well. All 76 focused source and projection tests passed locally.
