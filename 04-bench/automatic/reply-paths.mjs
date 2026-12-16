// Compare the same graphs and compiler with and without SQLite reply
// paths. Count new reachable endings rather than just extra samples.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join,resolve } from "node:path";
import { answerFields } from "../../compiler/bin/model/answer-replay.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";

import { writeSeeds } from "../../compiler/bin/model/write-outcomes.mjs";
import { retryHandoffs } from "../../compiler/bin/model/retry-handoffs.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const read = p=>JSON.parse(readFileSync(p,"utf8"));
const paths = process.argv.slice(2);
const refill = paths[0] === "--refill";
const retries = paths[0] === "--retries";
if (refill || retries) paths.shift();
assert(paths.length,"node reply-paths.mjs [--refill | --retries] REVIEW_DIRECTORY ...");
for (const dir of paths) {
  const rows = readdirSync(dir).filter(name=>/^review-\d+$/.test(name));
  const paths = rows.length ? rows.map(name=>join(dir,name)) :
    readdirSync(join(dir,"single")).map(name=>join(dir,"single",name,"proof"));
  const stats = retries ? {scanned:paths.length,starts:0,local:0,runs:0,repeated:0,replaced:0,timeout:0,expired:0,extended:0} :
    {programs:0,paths:0,complete:0,skipped:0,newEndings:0,improved:0,decisions:0,extra:0};
  if (refill) Object.assign(stats,{scanned:paths.length,confirmed:0});
  for (const path of paths.sort()) {
    const {files:[src],evidence:e} = read(join(path,"report.json"));
    const file = resolve(path,"..",src);
    const study = async (answers,observe)=>{
      const r = await crosscheck(bin,file,join(path,"current"),undefined,e.currentInduction,undefined,observe,answers);
      assert.equal(r.status,e.currentExecutions.status,file+" "+(r.error??r.disagreement?.reason??""));
      assert.equal(r.program.digest,e.currentExecutions.program.digest);
      return r;
    };
    if (retries) {
      if (e.currentExecutions?.status!=="sampled") continue;
      const answers=await answerFields(bin,file,e.currentExecutions.program.digest);
      const seeds=writeSeeds(), r=await study(answers,seeds.observe);
      if (!seeds.groups.size) continue;
      const history=await retryHandoffs(bin,file,r.program.digest,seeds);
      if (history.status==="unsupported") { stats.local++; continue; }
      assert(["sampled","unreached"].includes(history.status),file+" "+history.error);
      stats.starts++;
      stats.runs+=history.explored.runs;
      const twice=history.rows.filter(s=>s.write.kind===s.instead?.kind);
      stats.repeated+=Number(!!twice.length);
      stats.replaced+=twice.filter(s=>s.loss==="UncertainCrash").length;
      stats.timeout+=twice.filter(s=>s.loss==="TimedOut").length;
      stats.expired+=history.rows.filter(s=>s.expired).length;
      stats.extended+=twice.filter(s=>s.laterDatesFrom!==undefined).length;
      continue;
    }
    let answers = e.currentAnswers;
    if (refill && answers) {
      if (!answers.traces || !answers.rows.some(r=>!r.excluded && r.witness===undefined) &&
          !answers.traces.some(t=>t.trace?.some(x=>x.event?.timerId!==undefined))) continue;
      answers = await answerFields(bin,file,e.currentExecutions.program.digest);
      assert(answers && !["disagreement","unverified"].includes(answers.status),file);
      const named = r=>JSON.stringify([r.event,r.state,r.to]);
      const found = new Set(answers.rows.filter(r=>r.witness!==undefined).map(named));
      for (const row of e.currentAnswers.rows) {
        if (row.witness!==undefined && !e.currentAnswers.traces[row.witness].recovery) assert(found.has(named(row)),file+" "+named(row));
      }
      const extra = answers.traces.filter(t=>t.additional).length;
      stats.confirmed += extra;
      if (e.currentExecutions.status!=="sampled" || !extra && !answers.traces.some(t=>t.alarms)) continue;
    } else if (refill) continue;
    const a = await study(), b = await study(answers);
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
