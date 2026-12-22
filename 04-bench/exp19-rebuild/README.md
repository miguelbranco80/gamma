# Executable checks for the verification rebuild

[Goals](../../03-designs/rebuild-goals.md) · [Language guide](../../QUICKSTART.md)

From the repository root use Node 24, Rust with Cargo, npm and Z3 on `PATH`. Install the workspace once with `npm ci`.

```sh
npm run build:compiler
node --test 04-bench/exp19-rebuild/spec.test.mjs
```

The [companion test](spec.test.mjs) uses the independently written [cistern controller](../exp18-prototype/independent/cistern.gamma). Moving the checks into a required companion must preserve the five verdicts, including rejection of a changed shutoff threshold. Changing only the companion must invalidate an existing archive. The test also exercises mixed origins and malformed owner files.
