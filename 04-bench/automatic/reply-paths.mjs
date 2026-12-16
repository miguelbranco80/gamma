// Compare the same graphs and compiler with and without SQLite reply
// paths. Count new reachable endings rather than just extra samples.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join,resolve } from "node:path";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read = p=>JSON.parse(readFileSync(p,"utf8"));
const paths = process.argv.slice(2);
assert(paths.length,"node reply-paths.mjs REVIEW_DIRECTORY ...");
for (const dir of paths) {
  const rows = readdirSync(dir).filter(name=>/^review-\d+$/.test(name));
  const paths = rows.length ? rows.map(name=>join(dir,name)) :
    readdirSync(join(dir,"single")).map(name=>join(dir,"single",name,"proof"));
  const stats = {programs:0,paths:0,complete:0,skipped:0,newEndings:0,improved:0,decisions:0,extra:0};
  for (const path of paths.sort()) {
    const {files:[src],evidence:e} = read(join(path,"report.json"));
    const file = resolve(path,"..",src);
    const study = async answers=>{
      const r = await crosscheck(bin,file,join(path,"current"),undefined,e.currentInduction,undefined,undefined,answers);
      assert.equal(r.status,e.currentExecutions.status,file+" "+(r.error??r.disagreement?.reason??""));
      assert.equal(r.program.digest,e.currentExecutions.program.digest);
      return r;
    };
    const a = await study(), b = await study(e.currentAnswers);
    const gained = b.explored.replyPaths?.additionalEndings ?? [];
    assert.deepEqual(b.terminalCoverage.reached,[...a.terminalCoverage.reached,...gained].sort());
    stats.programs++;
    stats.paths += b.explored.replyPaths?.available ?? 0;
    stats.complete += b.explored.replyPaths?.completed ?? 0;
    stats.skipped += b.explored.replyPaths?.skipped ?? 0;
    stats.newEndings += gained.length;
    stats.improved += Number(gained.length>0);
    stats.decisions += a.explored.decisions;
    stats.extra += b.explored.decisions-a.explored.decisions;
  }
  console.log(dir,JSON.stringify(stats));
}
