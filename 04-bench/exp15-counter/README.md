# Choir print counter

Two singers can edit one [order](owner.txt) and confirm different versions. The [counter](original.gamma) sends a single request to the print room. The pickup name stays at the counter and can change while the room works.

## Run the trial

Use Node 24 and the checkout's runtime. From the repository root, build the compiler once with Rust and npm if needed.

```sh
npm run build:compiler
```

Run the complete test from the repository root.

```sh
node 04-bench/exp15-counter/counter.test.mjs
```

The [test](counter.test.mjs) checks and builds the original and each [edit](edits.mjs). It runs twenty histories per program through the generated client and SQLite, then removes its temporary files. Each history compares the request and public views with handwritten expectations. The test reopens the database to check that the last view persists.

The simulated print room can return the wrong song, swap the parts, report a timeout or lose an answer after dispatch. One singer changes the pickup name from inside the adapter, while a separate history lets the reply arrive first.

Each mistake and each change of policy must alter a public view in at least one history. The four refactors must agree with every observed step of the original. Agreement covers these examples only.
