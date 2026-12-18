// Reproduce the missing five seconds through the generated client, a real
// re-opened database and the field trial's independent receiving atlas.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {pathToFileURL} from "node:url";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {remoteLines} from "../../compiler/bin/model/remote-rule-text.mjs";
import {openAtlas} from "../field-trial/atlas.mjs";
import {fixture,gamma} from "./choice-cases.mjs";

const source=readFileSync(new URL("../field-trial/packet/baseline.gamma",import.meta.url),"utf8");

async function submit(program,dir,interrupt) {
  const prefix=join(dir,interrupt?"cold":"warm");
  const atlas=openAtlas(prefix+"-atlas.db",{write:interrupt?"interruptAfter":"timeoutAfter"});
  const open=()=>program.createCensus({db:prefix+"-client.db",externals:{Atlas:atlas.Atlas}});
  let app=open();
  try {
    app.create("job",{survey:"S2",species:"egret",gap:2});
    for (const [observer,birds] of [["Inès",9],["Noor",7]])
      app.count("job",{species:"egret",observer,birds});
    if (interrupt) {
      await assert.rejects(app.runner.pump("job"),e=>e===atlas.lost);
      await app.close();
      app=open();
    } else {
      const first=await app.runner.pump("job");
      assert.equal(first.abandonedRecovered,0);
      assert.equal(app.get("job").state.tag,"Checking");
      assert.equal(atlas.calls.length,1);
    }
    const sweep=await app.runner.pump("job");
    assert.equal(sweep.abandonedRecovered,Number(interrupt));
    assert.equal(app.get("job").state.tag,"Published");
    assert.equal(atlas.rows().length,1);
    assert.equal(atlas.rows()[0].entry.birds,7);
    return atlas.calls;
  } finally {
    await app.close();
    atlas.close();
  }
}

for (const seconds of [5,4]) test("the lookup gets "+seconds+"s even after reopening",async t=>{
  const {file,dir}=fixture(t,source.replace("find(survey, species, timeout: 5s","find(survey, species, timeout: "+seconds+"s"));
  const full=execFileSync(gamma,["review",file,"--out",join(dir,"audit")],{encoding:"utf8",timeout:180000});
  const report=JSON.parse(readFileSync(join(dir,"audit/report.json")));
  const e=report.evidence, digest=e.currentInduction.digest;
  assert.equal(report.status,"analyzed");
  assert.match(full,/Remote reply decisions · 7 of 7/);
  assert.match(full,/Published requires one earlier Atlas\.submit queue\. v1\.birds\.value = Atlas\.submit\.entry\.birds\./);
  const compact=decisionLines(report).join("\n");
  for (const text of [full,compact]) {
    for (const trigger of ["TimedOut","UncertainCrash"]) {
      const at=text.indexOf("Atlas.submit::"+trigger+(text===full?" L":" →"));
      assert.ok(at>=0,trigger);
      const section=text.slice(at).split(/timeout = /);
      assert.match(section[0],/queue Atlas\.find \(read\)/);
      assert.ok(section[1].startsWith(seconds+"s"));
    }
  }
  // A stale assignment cannot override an independently proved reply.
  delete e.replyAssignments;
  delete e.replyTables;
  assert.match(decisionLines(report).join("\n"),/Atlas\.submit::TimedOut → enter Checking · queue Atlas\.find/);
  e.remoteRules.rows.find(r=>r.event==="Atlas.submit::TimedOut").examples[0].request.timeoutMs=42;
  assert.deepEqual(remoteLines(e.remoteRules,digest),[]);
  assert.doesNotMatch(decisionLines(report).join("\n"),/Atlas\.submit::TimedOut → enter Checking/);
  const tmp=mkdtempSync(join(import.meta.dirname,".census-")), path=join(tmp,"census.ts");
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  execFileSync(gamma,["build",file,path]);
  const program=await import(pathToFileURL(path));
  for (const cold of [false,true]) {
    const calls=await submit(program,dir,cold);
    assert.deepEqual(calls.map(x=>[x.method,x.timeoutMs]),[["submit",5000],["find",seconds*1000]]);
    assert.deepEqual(calls[1].args,{survey:"S2",species:"egret"});
  }
});
