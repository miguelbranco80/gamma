// Open the labels only after the compiler and any readers have finished.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [release, path, readers] = process.argv.slice(2);
assert(release && path,"node score.mjs RELEASE_DIRECTORY RESULTS.json [READERS_DIRECTORY]");
const read = p=>JSON.parse(readFileSync(p,"utf8"));
const hash = text=>createHash("sha256").update(text).digest("hex");
const key = join(release,"answers.json");
assert.equal(hash(readFileSync(key)),readFileSync(join(release,"answers.sha256"),"utf8").split(" ")[0]);
const {original,candidates} = read(key);
const intents = new Map([[original,"original"],...candidates.map(x=>[x.sha256,x.intent])]);
const scores = read(path);
assert.deepEqual(scores.map(x=>x.id).sort(),[...intents.keys()].sort());
for (const row of scores) {
  assert.equal(row.digest,row.id);
  assert.equal(row.id===original,row.pair===undefined);
  row.intent = intents.get(row.id);
  row.code = hash("blind|"+row.id).slice(0,7);
}
assert.equal(new Set(scores.map(x=>x.code)).size,scores.length);
if (readers) for (const style of ["short","full"]) {
  const rows = read(join(readers,"reader-"+style+".json"));
  assert.deepEqual(rows.map(r=>r.code).sort(),scores.map(r=>r.code).sort());
  for (const x of scores) {
    const row = rows.find(r=>r.code===x.code);
    assert(["inspect","matches","unclear"].includes(row.verdict) && row.reason);
    x[style] = row.verdict;
  }
}
for (const [label,xs] of Object.entries(Object.groupBy(scores,s=>s.intent))) {
  console.log(label,xs.length);
  for (const key of ["single","recover","pair",...(readers?["short","full"]:[])]) {
    if (!xs[0][key]) continue;
    const counts = Object.groupBy(xs,x=>x[key]);
    console.log(" ",key,Object.entries(counts).map(([k,v])=>k+" "+v.length).join(", "));
  }
}
