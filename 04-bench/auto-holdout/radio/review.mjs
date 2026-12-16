// One source, the same source with process loss, and two sources.
// All paths given to the CLI are independent of the owner's labels.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync,readFileSync,mkdirSync,writeFileSync } from "node:fs";
import { resolve,join } from "node:path";

const [mode,folder] = process.argv.slice(2);
assert(["single","recover","pair","score"].includes(mode) && folder,"Expected mode and directory");
const binary = resolve(process.env.GAMMA_BIN ?? join(import.meta.dirname,"../../../compiler/bin/gamma"));
const work = resolve(folder);
const read = file=>readFileSync(file,"utf8");
const sealed = join(work,"sealed");
const baseline = read(join(sealed,"baseline.txt")).trim();
const ids = readdirSync(sealed).filter(f=>f.endsWith(".gamma")).map(f=>f.slice(0,-6)).sort();
assert.equal(ids.length,17);
assert(ids.includes(baseline));
function source(key) {
  assert.match(key,/^[0-9a-f]{64}$/);
  const source = read(join(sealed,key+".gamma"));
  assert.equal(createHash("sha256").update(source).digest("hex"),key);
  return source;
}
const scores = [];
for (const hash of ids) {
  const label = hash.slice(0,8);
  const phases = ["single","recover",...(hash===baseline ? [] : ["pair"])];
  if (mode==="score") {
    const row = {hash};
    for (const phase of phases) {
      const dir = join(work,phase,label);
      const previous = phase==="pair";
      if (previous) assert.equal(read(join(dir,"before.gamma")),source(baseline));
      assert.equal(read(join(dir,previous?"after.gamma":"app.gamma")),source(hash));
      const result = JSON.parse(read(join(dir,"proof/report.json")));
      assert.equal(result.files.length,previous?2:1);
      if (phase==="recover") assert.ok(result.evidence.recovery);
      row[phase] = result.status;
    }
    scores.push(row);
  } else if (phases.includes(mode)) {
    const dir = join(work,mode,label),inputs = mode==="pair"?["before.gamma","after.gamma"]:["app.gamma"];
    mkdirSync(join(work,mode),{recursive:true});
    mkdirSync(dir);
    if (mode==="pair") writeFileSync(join(dir,"before.gamma"),source(baseline));
    writeFileSync(join(dir,inputs.at(-1)),source(hash));
    const p = spawnSync(binary,["review",...inputs,...(mode==="recover"?["--recover"]:[]),"--out","proof"],
      {cwd:dir,encoding:"utf8",timeout:240000,maxBuffer:32<<20});
    writeFileSync(join(dir,"review.txt"),p.stdout);
    assert.ifError(p.error);
    const report = JSON.parse(read(join(dir,"proof/report.json")));
    assert(["analyzed","preserved","changed","incompatible","failed","unverified","review"].includes(report.status));
    assert.equal(p.status,["analyzed","preserved"].includes(report.status)?0:report.status==="unverified"?2:1,p.stderr);
    console.log(hash,report.status);
  }
}
if (mode==="score") console.log(JSON.stringify(scores,null,2));
