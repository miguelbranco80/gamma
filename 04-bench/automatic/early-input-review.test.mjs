// Run the installed CLI against the program alone. A database disagreement
// must fail inspection even when the independent business examples are absent.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { brief } from "../../compiler/bin/model/brief.mjs";

const bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const app=readFileSync(resolve(import.meta.dirname,"../litter/cleanup.gamma"),"utf8");
const runtime=new URL("../../runtime/src/index.ts",import.meta.url).href;

test("the short review reads both histories and fails when SQLite drops the caller input",t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-before-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function run(source,out,env=process.env) {
    writeFileSync(join(dir,"main.gamma"),source);
    const cmd=spawnSync(bin,["review","main.gamma","--brief","--out",out],
      {cwd:dir,encoding:"utf8",env,timeout:95000});
    assert.ifError(cmd.error);
    const report=JSON.parse(readFileSync(join(dir,out,"report.json")));
    assert.equal(cmd.stdout,brief(report,out)+"\n");
    return {code:cmd.status,status:report.status,text:cmd.stdout,result:report.evidence.earlyInputs,
      inventory:report.evidence.callerDeferrals};
  }
  const changed=app.replace("ignore Choose","defer Choose");
  const a=run(app,"a"), b=run(changed,"b");
  for (const s of [a,b]) {
    assert.equal(s.code,0,s.text);
    assert.equal(s.result.status,"sampled");
  }
  assert.match(a.text,/Choose · Counting ignores it, Choosing queues Phone.text/);
  assert.match(a.text,/Cancel stops both before writes \("Cancelled"\)[.] Texting ignores both/);
  // A handled stay prevents that entire compact table. The brief must
  // retain the original two SQLite runs when this stronger claim is absent.
  const stay=app.replace("ignore Choose\n    ignore Cancel",
    "on Choose(other) => stay Texting(teams)\n    ignore Cancel");
  const fallback=run(stay,"fallback");
  assert.equal(fallback.code,0,fallback.text);
  assert.match(fallback.text,/ignored Choose.*another run/);
  assert.doesNotMatch(fallback.text,/Texting ignores both/);
  assert.match(b.text,/saved Choose.*replayed.*queued write Phone.text/);
  const fault=join(dir,"lost.mjs");
  writeFileSync(fault,`
    import { SqliteGammaStore } from ${JSON.stringify(runtime)};
    const enqueue=SqliteGammaStore.prototype.enqueueDeferredInTx;
    SqliteGammaStore.prototype.enqueueDeferredInTx=function(id,event) {
      if (!event.eventId?.startsWith("caller-")) return enqueue.call(this,id,event);
    };`);
  const c=run(changed,"c",{...process.env,NODE_OPTIONS:"--import="+pathToFileURL(fault).href});
  assert.equal(c.code,1,c.text);
  assert.equal(c.status,"failed");
  assert.equal(c.result.status,"disagreement");
  assert.equal(c.inventory.status,"disagreement");
  assert.match(c.inventory.error,/Different SQLite requests, alarms or deferred inputs/);
  assert.match(c.text,/SQLite retained different timers or deferred inputs/);
  assert.doesNotMatch(c.text,/saved Choose/);
});
