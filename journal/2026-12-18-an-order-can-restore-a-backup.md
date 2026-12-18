# What if an edit reads the backup?

18 December 2026

The door decision reads a selection flag. An edit restores that flag from a backup. Looking only at the branch, any Boolean backup seems possible. In one version both flags start equal and restoring the backup preserves that equality. Another version keeps them opposite. A mutation lets the flags drift and a later edit opens the door.

The [proof](../compiler/bin/model/live-reply-exits.mjs) tries a short equality or inequality from the existing vocabulary. At every send and surviving edit we ask if the branch could become enabled or the extra fact could fail. The proof only needs the fact for an answer that could enable the branch on some final stored value. The hypothetical value shares the answer, time and immutable context. It does not fix the intermediate fields.

On a first group of 32 [programs](../04-bench/automatic/witness-replay/backup-matrix.mjs), 16 really opened. Of 16 impossibilities, demanding the extra fact on every answer proved eight. Restricting it to relevant answers proved all 16. Repeating for both choices gave 32 committed examples and 32 exclusions over 64 programs. The separate SQLite oracle ran 3,840 histories including 1,280 refusals. This still tests a small family of updates. A correct guess needs a complete check before it can help a witness verdict.
