// Keep open results as well as later replacements.
import assert from "node:assert/strict";
import { mkdirSync,readFileSync,writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import { timerPaths } from "../../compiler/bin/model/timer-paths.mjs";
import { corpus } from "./bare.mjs";
import { hash } from "../../compiler/bin/model/load.mjs";

assert.equal(process.argv.length,4,"Pass a prepared field directory and a new output directory");
const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const field=resolve(process.argv[2]),out=resolve(process.argv[3]),src=join(out,"programs");
mkdirSync(out);
const rows=corpus(src).filter(x=>x.executable).map(x=>[x.file,join(src,x.file),x.sha256]);
const extra=JSON.parse(readFileSync(join(field,"inputs.json"))).map(r=>
  [r.app+"/"+r.id,join(field,r.app,r.id+".gamma"),r.digest]);
assert.equal(rows.length,22);
assert.equal(extra.length,32);
const results=[];
for (const [entry,file,digest] of [...rows,...extra]) {
  assert.equal(hash(readFileSync(file)),digest);
  const dir=join(out,"case-"+results.length);
  mkdirSync(dir);
  const result=await timerPaths(gamma,file,undefined,dir);
  const timers=result?.timers??[];
  if (result) {
    assert.equal(result.status,"analyzed",entry+" "+result.error);
    writeFileSync(join(dir,"result.json"),JSON.stringify(result,null,2)+"\n");
  }
  const samples=timers.filter(t=>t.sample);
  if (samples.length) console.log(entry,samples.map(t=>[t.event,t.sample.start.dueAtMs,t.sample.replacement.dueAtMs]));
  results.push({entry,sha256:digest,status:result?.status??"no timers",questions:timers.length,samples:samples.length});
}
writeFileSync(join(out,"summary.json"),JSON.stringify(results,null,2)+"\n");
console.log(results.length,"programs,",results.filter(r=>r.samples).length,"with examples");
