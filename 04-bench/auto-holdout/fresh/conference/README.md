# Conference paper selection

Each submission has one author. The host supplies trusted identities and reviewer expertise. The public `v1` view starts at **Submitted**, shows **Under review** after the first eligible report and announces the decision after the second.

* A report needs an integer score from 1 through 5 and a reviewer distinct from the author. Two different reviewers must participate. A repeated reviewer cannot amend a submitted mark. Discarded reports leave the first report intact, including across restarts.
* Only the author can withdraw before the decision. Withdrawal and all decisions are final.
* Selection requires at least one expert, both scores at least 3 and a combined score of at least 7. Otherwise the paper is **Declined**. Selected papers earn **Oral** for totals of 9 or 10 and **Poster** otherwise. The committee permits one expansion of the oral program, promoting a pair of expert scores of 4 and 4.

## Replay

Use Node 24 with `@gamma/runtime` available. Build each source in `variants.mjs` with `gamma check paper.gamma` and `gamma build paper.gamma paper.ts`. Pass the imported TypeScript module and a scratch directory to `await replay(mod, dir)` from `oracle.mjs`.

The oracle reads only the public view from a real SQLite client. A separate decision table covers all 100 ordered score and expertise combinations. Seven additional schedules cover identities, score boundaries, repeated reports, withdrawal, finality and reopening the store.

The unchanged source, reversed format branch and equivalent expertise expression must yield identical observations. The expanded oral program changes only the two-expert 4/4 result. Every regression must produce a concrete view mismatch with its named issue.
