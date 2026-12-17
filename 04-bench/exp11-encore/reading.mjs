// The frozen trial generates anonymous inputs. The compiler only sees
// app.gamma (+ before.gamma in the paired trial), never the station brief.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readingTrial } from "../automatic/reader-trial.mjs";
import { candidates } from "./variants.mjs";

const read = name => readFileSync(join(import.meta.dirname, name), "utf8");
const owner = read("owner.txt");
const original = read("original.gamma");
const edits = candidates(original, read("playlist.mjs")).filter(x => x.kind !== "host");
const sources = { original, ...Object.fromEntries(edits.map(x => [x.id, x.source])) };
const inputs = [["owner.txt", owner], ...Object.entries(sources).map(([id, text]) => [id+".gamma", text])];
const files = ["playlist.mjs", "variants.mjs", "owner.mjs", "trial.mjs"];
const hash = xs => createHash("sha256").update(JSON.stringify(xs)).digest("hex");
const digest = hash([...inputs, ...files.map(name => [name, read(name)])]);
assert.equal(hash(inputs), "e1275820c7d6b405e2c63d8f132b7f6f1c82512b56d6777148275f3c654fe154");
assert.equal(digest, "93086b589f03b4ed77a726f7eb862919be4117c17934cfc46a2f9988b12d588e");

const instructions = view => `Read OWNER.md and 16 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer or try to guess how many are faulty. ` + (view === "pair" ?
  `Each file compares a reference implementation before.gamma, which meets the brief, to a candidate app.gamma. Judge app.gamma. A difference by itself doesn’t say which requirement, if any, was broken.` :
  `No reference implementation is provided.`) + `

Judge the Gamma program. Assume valid starts and inputs under the owner's rules. Assume the scheduler implements its stated storage and refusal rules. The worker eventually resumes and the scheduler eventually answers. A write in progress at a worker crash returns UncertainCrash on recovery. The program must also handle an absent or mismatched receipt as described by the owner. You do not need to prove that the host or the scheduler works.

Choose "violates" if you can identify a specific departure from the brief, including a deliberate change of requirement. Choose "meets" when the evidence supports the described implementation behavior. Choose "unknown" when important evidence is missing or ambiguous. A successful check alone does not establish the requirements. For each candidate give one short reason naming a decisive fact or gap. Please don't include colons or semicolons in the prose.
`;

const labels = () => Object.fromEntries(edits.map(({ id, kind }) => [
  id, ["ten", "challenger"].includes(kind) ? "policy" : kind
]));
await readingTrial({ sources, owner, digest, instructions, labels });
