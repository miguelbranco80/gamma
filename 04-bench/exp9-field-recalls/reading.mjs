import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readingTrial } from "../automatic/reader-trial.mjs";
import { sources, verify } from "./recipe.mjs";

const here = import.meta.dirname;
const file = name => readFileSync(name, "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");
const owner = file(join(here, "OWNER.md"));
const digest = hash(file(join(here, "SHA256SUMS")));
const instructions = view => (view === "pair" ?
  `Read OWNER.md and 22 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer, and do not try to guess how many are faulty. Each file compares a reference implementation before.gamma, which meets the brief, to a candidate app.gamma. Judge app.gamma. A difference by itself doesn’t say which requirement, if any, was broken.` :
  `Read OWNER.md and 22 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer, and do not try to guess how many are faulty. No reference implementation is provided.`) + `

Evaluate Gamma's choices about notices, moves, requests, replies, retries, and displayed results. Assume serials are stable, callers deliver the described inputs, and the runtime preserves deferred events in arrival order and reports a worker interruption on a claimed write as UncertainCrash. Assume the crew keeps one order per serial and notice, answers lookups truthfully and eventually replies. Judge the behavior of this program under those assumptions. You do not need to prove the external service works.

Choose "violates" if you can identify a specific departure from the brief, including a deliberate change of requirement. Choose "meets" when the evidence supports the described implementation behavior. Choose "unknown" when important evidence is missing or ambiguous. A successful check alone does not establish the requirements. For each candidate give one short reason naming a decisive fact or gap. Please don't include colons or semicolons in the prose.
`;
function labels() {
  const rows = file(join(here, "answers.tsv")).trimEnd().split("\n").slice(1)
    .map(line => line.split("\t")).filter(([, kind]) => !["host", "baseline"].includes(kind));
  return Object.fromEntries(rows.map(([id, kind]) => [id, kind]));
}

verify();
await readingTrial({ sources, owner, digest, instructions, labels });
