# Local file archive

Give a ticket one immutable file, up to 4 MiB. Use Node 24.3+, npm and `gamma` on PATH on macOS or Linux. No package install is needed. Build again after moving this directory or the Gamma runtime.

```sh
npm run build
node archive.mjs init
node archive.mjs put order-42 README.md
node archive.mjs status order-42
node archive.mjs check order-42
cmp README.md .archive/files/order-42.bin
```

Keep using the same private directory. The default is `.archive` under the current directory. Set `ARCHIVE_HOME` before `init` to choose another. Use lowercase ASCII letters, digits, underscores or hyphens for IDs. Start with a letter or digit and use at most 64 characters.

## Recover a ticket

If storage goes offline, restore the original `files` directory, then run `node archive.mjs resume order-42`. Once accepted, a ticket survives loss of the source file. Each invocation takes at most five steps. Run `resume` again for pending work. There is no background process.

- `status` reads the saved decision. `check` compares the live file to the saved SHA-256 digest.
- Repeating `put` with the same bytes reopens the ticket. Different bytes or an occupied destination require a new ID. A completed ticket never repairs or replaces a damaged file.
- Exit codes are 0 for success, 1 for input or service errors, 2 for conflict, 3 for pending, and 4 for failed integrity checks.

[Gamma](main.gamma) checks vacancy, requests publication, then resolves uncertain writes by looking up the digest. Only confirmed absence permits another write. [The adapter](adapters.mjs) publishes a fully written file with a create-only hard link. Use a trusted local filesystem supporting hard links, directory sync and SQLite locking. Keep the databases and files together. The database retains an unencrypted copy of the bytes. An abrupt exit can leave a hidden `.part` file.

## Test and verify

```sh
npm test
gamma explain main.gamma Reconciling
npm run verify
```

Tests use temporary local files, exit inside a write before and after publication, and check recovery from a lost reply. Verification needs Java and TLC. The [policy](main.policy) checks event order in a bounded model. Runtime contracts check destinations and receipts. File contents and filesystem behavior are covered by tests.
