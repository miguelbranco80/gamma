# A verdict without its reason

19 December 2026

The [applications check at `4435e4ee`](https://github.com/miguelbranco80/gamma/actions/runs/50482918759) failed on “early input replay reads the newly saved bit”. The program queues `Early`, then `Go` saves the opposite Boolean. Replay should read the new bit. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/booleans.test.mjs#L239-L269) expected `sampled` from the execution comparison and got `unverified`.

This was neither a demonstrated wrong result nor a successful comparison. [The comparison](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/crosscheck.mjs) starts with that status and can return an error message. The assertion inspected only the status. The job log did not include the underlying reason. The published applications archive had no matching probe diagnostic. The failed assertion occurred before the test's later executable checks.

I verified that only Markdown changed between the failing revision and `170be4c6`. I built the latter in a clean temporary directory with Cargo offline, Node 24.22.1 and the local TLC jar. The single existing test passed on macOS arm64.

```sh
node --test --test-name-pattern 'early input replay reads the newly saved bit' 04-bench/automatic/booleans.test.mjs
```

The cause remains unknown. A local pass cannot explain the hosted failure. The [evidence design](../03-designs/verification-core/evidence.md#keep-the-result-reviewable) should require the failing stage, error and last confirmed observation for incomplete checks. No test or verifier code changed.
