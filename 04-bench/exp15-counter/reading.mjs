import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {readingTrial} from "../automatic/reader-trial.mjs";
import {programs} from "./edits.mjs";

const read=name=>readFileSync(new URL(name,import.meta.url),"utf8");
const hash=s=>createHash("sha256").update(s).digest("hex");
const owner=read("owner.txt"), all=programs(read("original.gamma"));
const names=["README.md","counter.test.mjs","edits.mjs","original.gamma","owner.txt"];
const files=Object.fromEntries(names.map(n=>["04-bench/exp15-counter/"+n,hash(read(n))]));
const sources=Object.fromEntries(all.map(({id,source})=>[id,source]));
const published=["owner.txt",...Object.keys(sources).sort().map(id=>"sources/"+id+".gamma")];
const checksums=Object.fromEntries(published.map((file,i)=>[file,hash(i?sources[file.slice(8,-6)]:owner)]));
const blind=published.map(file=>checksums[file]+"  "+file+"\n").join("");
assert.equal(hash(blind),"ee5aab3658cdf63963302d414766fb96c3bffdb0c109366f9a63f04791daef34");

const manifest={algorithm:"sha256",files,tests:17,historiesPerProgram:20,historiesRun:340,
  variants:all.map(({source,...row})=>({...row,sha256:hash(source)})),
  blind:{sha256:hash(blind),files:checksums}};
const digest=hash(JSON.stringify(manifest,null,2)+"\n");
assert.equal(digest,"dbbf93d71f30940cbed13b34acfef6c3d42d213cb34845a17b61db63ffa75cd6");

const instructions = view => `Read OWNER.md and 16 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer or try to guess how many are faulty. ` + (view === "pair" ?
  `Each file compares a reference implementation before.gamma, which meets the brief, to a candidate app.gamma. Judge app.gamma. A difference by itself doesn’t say which requirement, if any, was broken.` :
  `No reference implementation is provided.`) + `

Judge the Gamma program. Assume the host, services, storage, clocks, callers and inputs respect the brief. A write in progress at a worker crash returns UncertainCrash on recovery. You do not need to verify the implementation of the host, runtime or other services.

Choose "violates" if you can identify a specific departure from the brief, including a deliberate change of requirement. Choose "meets" when the evidence supports the described implementation behavior. Choose "unknown" when important evidence is missing or ambiguous. A successful check alone does not establish the requirements. For each candidate give one short reason naming a decisive fact or gap. Please don't include colons or semicolons in the prose.
`;

const labels=()=>Object.fromEntries(all.slice(1).map(({id,kind})=>[
  id,({control:"refactor",policy:"policy",fault:"mistake"})[kind]
]));
await readingTrial({sources,owner,digest,instructions,labels});
