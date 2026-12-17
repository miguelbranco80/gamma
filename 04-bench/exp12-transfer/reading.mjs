// The review driver receives only the programs. The manifest commits to
// the owner's text too. Two mutations of the service are separate tests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readingTrial } from "../automatic/reader-trial.mjs";
import { programs } from "./edits.mjs";

const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
const owner = read("owner.txt");
const all = programs(read("original.gamma"));
const sources = Object.fromEntries(all.map(({id, source}) => [id, source]));
const hash = text => createHash("sha256").update(text).digest("hex");
const names = Object.keys(sources).sort();
const inputs = [["owner.txt", owner], ...names.map(id => ["sources/" + id + ".gamma", sources[id]])];
const manifest = inputs.map(([file, text]) => hash(text) + "  " + file + "\n").join("");
assert.equal(hash(manifest), "a246041e43857c0df74f0f6437d7cd6448503c83df2271dd5e9276a8b0fe9b2f");
const files = ["cases.mjs", "drive.mjs", "edits.mjs", "fleet.mjs", "oracle.mjs", "trial.mjs"];
const digest = hash(JSON.stringify([manifest, ...files.map(file => [file, read(file)])]));
assert.equal(digest, "ab0e0a522805ccdabb1a561dc6ca2f9e5ed8d441552e83d82f49d849040a0a65");

const instructions = view => `Read OWNER.md and 16 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer or try to guess how many are faulty. ` + (view === "pair" ?
  `Each file compares a reference implementation before.gamma, which meets the brief, to a candidate app.gamma. Judge app.gamma. A difference by itself doesn’t say which requirement, if any, was broken.` :
  `No reference implementation is provided.`) + `

Judge the Gamma program. Assume the host, services, storage, clocks, callers and inputs respect the brief. A write in progress at a worker crash returns UncertainCrash on recovery. You do not need to verify the implementation of the host, runtime or other services.

Choose "violates" if you can identify a specific departure from the brief, including a deliberate change of requirement. Choose "meets" when the evidence supports the described implementation behavior. Choose "unknown" when important evidence is missing or ambiguous. A successful check alone does not establish the requirements. For each candidate give one short reason naming a decisive fact or gap. Please don't include colons or semicolons in the prose.
`;

const labels = () => Object.fromEntries(all.slice(1).map(({id, kind}) => [
  id, ({control: "refactor", policy: "policy", fault: "mistake"})[kind]
]));
await readingTrial({sources, owner, digest, instructions, labels});
