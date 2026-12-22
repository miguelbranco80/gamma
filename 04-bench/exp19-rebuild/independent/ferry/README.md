# FerryDeck

One [instance](app.gamma) accepts loads in whole tonnes, enforces a per-lane limit and a combined limit, then files the sealed [manifest](app.spec.gamma) once. It checks the voyage on the receipt. The caller supplies the measurements and a unique voyage. Acknowledgement is evidence about filing only. The example uses invented limits and omits physical stability.

After [setup](../README.md#setup), from the repository root run

```sh
app=04-bench/exp19-rebuild/independent/ferry
compiler/bin/gamma check "$app/app.gamma"
compiler/bin/gamma test "$app/app.test.gamma"
compiler/bin/gamma ci "$app/app.gamma"
```

The author reported a first-pass build, then added two invariants and all six orders of three actions after sealing. The rerun met 18 requirements. The [eight examples](app.test.gamma) passed 65 assertions over 14 orders. The 18-state TLC model checked filing progress. The separate, unbounded question about progress remained open.

Omitting starboard from the total permitted 31 tonnes on a 30-tonne deck. Gamma reproduced a veto against the filing rule. Swapping the outgoing weights was subtler. Both lanes were still legal. All required proofs held, but `seal_once` expected port 17 and starboard 13 and observed them reversed. The author had to combine two documentation sections to understand why `enforce` could check limits but could not read the saved manifest.
