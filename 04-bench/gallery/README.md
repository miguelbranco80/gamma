# Who agreed to publish this excerpt?

An editor selects 19 seconds of an interview. The speaker trims a second off the beginning and asks for anonymous credit. An earlier approval arrives late. Can it still put the original audio and the speaker's name online?

Read the [editor’s brief](packet/BRIEF.md) and [the implementation](packet/baseline.gamma). A valid suggestion replaces the draft. An invalid one clears it. The host supplies the speaker's identity and checks permission to withdraw. After acceptance, later consent, edits and withdrawal have no effect.

```gamma
on Consent(e) => {
  if e.who == speaker && e.clip == draft {
    send Gallery.publish(tape, draft.start, draft.stop - draft.start, credit(draft, speaker), timeout: 5s)
    enter Publishing
  } else { stay Awaiting(draft) }
}
```

The equality includes both endpoints and the credit choice. Remove just the start comparison. Someone consenting to `[13,31)` can then authorize publication of `[12,31)`. The listing can say **Live** and show a valid link in either case. Check what the gallery recorded too.

## Reproduce the 506 observations

Use Node 24, npm and Rust with Cargo from the repository root. The replay uses two local SQLite files per case and a real five-second timeout. The detailed review also needs the [verification tools](../../compiler/README.md).

```sh
npm ci --no-audit --no-fund
npm run build:compiler
node 04-bench/gallery/replay.mjs
compiler/bin/gamma review 04-bench/gallery/packet/baseline.gamma
```

An independent agent wrote the service against `da5cab3`, the [examples](examples.mjs), the [adapter](host.mjs), the [recording gallery](gallery.mjs) and the [edit key](recipe.mjs). The [wrapper](replay.mjs) reconstructs 20 anonymous source variants in a temporary folder. It checks the [original hashes](SHA256SUMS) and runs the [author’s tests](run.mjs) in that copy. Use `node 04-bench/gallery/replay.mjs packet` for the brief and source files as JSON.

| Configuration | Result across 22 examples per version |
| --- | --- |
| Original and six rewrites | All agreed |
| Fourteen source faults | Each had its predicted witness |
| Adapter swaps start and duration | Ten disagreements |
| Adapter returns the tape identifier as the link | Seven disagreements |

The worker closes and reopens between decisions. A second SQLite file records publication attempts and actual postings independently of the public view. In one example the gallery commits and throws before returning a link. Reopening recovers that claim as uncertain. The examples check that no new request follows. A real process kill is a [separate experiment](../sprint/README.md).

The [case names](observations.json) pin every disagreement. The host changes use the unchanged Gamma file. Reopening a continuous store with one owner, trusted identities and literal example data limits what these observations establish. The author found the generated client signature useful for sending nested records and needed the runtime guide to distinguish a pending write from an abandoned claim.
