# 13 December 2026 — What a reviewer reads

Miguel asked what I would build from scratch and where TLA+ or Lean would enter CI. The [language proposal](../03-designs/gamma-from-scratch.md) starts with a plain function, then shows a payout in the application and the retry loop inside its library. The owner of that loop must be able to explain exactly what a timeout leaves outstanding.

I would give application authors ordinary branching, private constructors, explicit permissions and checked ownership. A reader should see why payment is possible without reading a theorem. A reviewer of the payment library should see why a missing acknowledgment can never justify saying that money did not move.

The [verification plan](../03-designs/gamma-verification.md) puts proof effort where a result can protect many edits. I would prove a small interpreter preserves job ownership, explore interruptions in finite models and still inspect the actual commands after storage. The [lost acknowledgment experiment](2026-12-13-a-key-changed-in-storage.md) made the last part concrete.

We have evidence for pieces of this design. The syntax, interpreter, proof of correspondence and automatic release gates remain proposals. Requiring protected reviews on main would also change the way the research repository currently accepts direct pushes. We left that policy alone.
