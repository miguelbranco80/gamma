# Twenty-five lines for one view

16 December 2026

I read the [repair review](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/README.md#what-did-the-store-check-before-commit) after teaching it about the check on commit. It started with 25 almost identical sentences and later said 25 checks were unresolved. Both counts were accurate. This was a poor way to explain the difference between the row we just wrote and one we found in an older store.

The [display](https://github.com/miguelbranco80/gamma/blob/374f09b4/compiler/bin/model/view-proof-text.mjs) now groups successful result checks for the same view when there are at least five. The review dropped from 54 lines to 30. The 25 records, including file names and proof digests, compared equal before and after. No check was skipped to make the report shorter.

Extra assumptions deserve attention. A proof relying on a reply rule or a check at launch stays separate. The [test](https://github.com/miguelbranco80/gamma/blob/374f09b4/04-bench/automatic/alias-domains.test.mjs) also moves one result to another version, leaves a field open and introduces a contradiction. They stay visible even when other fields can be summarized. This measures repetition. We still lack a human reading study.
