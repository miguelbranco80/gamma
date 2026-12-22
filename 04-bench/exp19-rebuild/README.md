# Executable checks for the verification rebuild

[Goals](../../03-designs/rebuild-goals.md) · [Language guide](../../QUICKSTART.md)

From the repository root use Node 24, Rust with Cargo, npm and Z3 on `PATH`. Install the workspace once with `npm ci`.

```sh
npm run build:compiler
compiler/bin/gamma test 04-bench/exp19-rebuild/payout.test.gamma
compiler/bin/gamma test 04-bench/exp19-rebuild/writer.test.gamma
node --test 04-bench/exp19-rebuild/*.test.mjs
```

The [companion test](spec.test.mjs) uses the independently written [cistern controller](../exp18-prototype/independent/cistern.gamma). Moving the checks into a required companion must preserve the five verdicts, including rejection of a changed shutoff threshold. Changing only the companion must invalidate an existing archive. The test also exercises mixed origins and malformed owner files.

The [Payout scenarios](payout.test.gamma) exercise the original program, including the millisecond before a retry and an abandoned handoff. The [Writer scenario](writer.test.gamma) uses the shipping v2 caller and two independent receipt records. The [negative controls](scenarios.test.mjs) change the retry time and authority and attempt to inject a stale result. These examples exercise generated decisions and storage. They do not establish that an external bank or ledger implements the assumed behavior.

To check the linked programs and their examples together, install Java and run `npm run tools:tlc` first.

```sh
compiler/bin/gamma ci 04-bench/exp4-payments/writer.gamma \
  --peer 04-bench/exp4-payments/payout-v2.gamma --joint \
  --test 04-bench/exp19-rebuild/writer.test.gamma
```

The [CI tests](spec.test.mjs) invalidate an archived scenario after a single input changes. They also distinguish a failing example from a false invariant and reject a test aimed at a different file, even with the same program text.
