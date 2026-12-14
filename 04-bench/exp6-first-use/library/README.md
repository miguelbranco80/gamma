# Lending desk

Each physical copy has its own book ID. A librarian can place one hold, issue that copy to the exact name on the hold, and check it back in for anyone to borrow next.

## Run locally

With Node 24, npm and Rust installed, start at the Gamma repository root.

```sh
npm run build:compiler
export PATH="$PWD/compiler/bin:$PATH"
cd 04-bench/exp6-first-use/library
npm test
```

The tests build the local bindings and run independent processes against disposable databases. Rebuild with `npm run build` after editing the Gamma program or moving the app or checkout. No package install is required.

## Try a loan

Run these commands one at a time in this directory. Use fresh book IDs if you have already tried this example.

```sh
node library.mjs hold Dune "Ana Mei"
node library.mjs hold Emma Rob
node library.mjs issue Dune Rob
node library.mjs status Dune
node library.mjs issue Dune "Ana Mei"
node library.mjs return Dune
node library.mjs status Dune
node library.mjs status Emma
```

The third command exits with code 1. Dune remains held for Ana Mei until the correct issue. The last two commands show Dune available and Emma held for Rob.

## Storage and behavior

- The first use of any book ID creates an available copy, even for a status query. Names and IDs are case sensitive after trimming surrounding whitespace. Quote names with spaces.
- The default database is `library.sqlite` beside the CLI. Set `LIBRARY_DB` to use a separate file. Run one command at a time as a trusted librarian. The database contains patron names.
- `main.gamma` decides which loans are allowed and provides a public reply with the current status and any rejection from the last action. A status query displays only the current status. The Node caller handles arguments, persistence and output.
- Successful actions and status queries exit with 0. Rejected actions exit with 1 and print the reason on stderr. Invalid command syntax exits with 2. Node 24 may separately warn about experimental SQLite support.

With Java and TLC installed, `npm run verify` checks a reachable loan and a deliberately weak property. Every issued copy has had a hold sometime in its lifetime. That alone cannot establish that the patron matches or that a hold is still active. The tests compare the named patrons across restarts.
