// Exercise the real scorer with one frozen self-pair. Full runs stay
// separate so every small compiler change needn't pay for 460 reviews.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fingerprints, overlap } from "./overlap.mjs";
import { digest } from "./subjects.mjs";
import { compareReadings } from "./readings.mjs";

test("rebuild all historical inputs and refuse partial or inconsistent scores",t=>{
  const dir=mkdtempSync(join(tmpdir(),"gamma-history-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const out=join(dir,"runs"), key="root/e999ff";
  function run(mode,selection=[],reject) {
    const r=spawnSync(process.execPath,[join(import.meta.dirname,"history.mjs"),mode,out,...selection],
      {encoding:"utf8",maxBuffer:2<<20,timeout:90000});
    assert.ifError(r.error);
    if (!reject) { assert.equal(r.status,0,r.stderr); return r.stdout; }
    assert.equal(r.status,1,r.stderr);
    assert.match(r.stderr,reject);
  }
  const read=f=>readFileSync(f,"utf8");
  const load=f=>JSON.parse(read(f));
  const save=(f,d)=>writeFileSync(f,JSON.stringify(d));
  const manifest=join(out,"manifest.json");
  run("plan");
  const rows=load(manifest);
  assert.equal(rows.length,191);
  assert.equal(rows.filter(r=>r.singleRecovery).length,75);
  assert.equal(rows.filter(r=>r.old.pair && r.sourceSHA256===r.previousSHA256).length,9);
  assert.equal(rows.find(r=>r.app+"/"+r.id===key).label,"badge/unchanged");
  run("score",["missing"],/AssertionError/);
  run("recover",[key],/No eligible reports/);
  run("single",[key]);
  run("score",[key],/ENOENT/);
  run("pair",[key]);
  run("score",[],/ENOENT/);
  const score=JSON.parse(run("score",[key]));
  assert.equal(score.complete,false);
  assert.deepEqual(score.scope.singleRecovery,{sampled:1});
  assert.deepEqual(score.scope.selfPairs,{preserved:1});
  assert.deepEqual(score.totals.total,{single:{analyzed:1},pair:{preserved:1},recover:{}});
  assert.match(score.rows[0].brief,/^ANALYZED/);

  function rejectAfter(files,modify,reason=/AssertionError/) {
    const original=files.map(read);
    try { modify(); run("score",[key],reason); }
    finally { files.forEach((f,i)=>writeFileSync(f,original[i])); }
  }
  run("read",[key],/ENOENT/);
  run("plain",[key]);
  const reading=JSON.parse(run("read",[key]));
  assert.equal(reading.complete,false);
  assert.equal(reading.views,1);
  assert.equal(reading.programs,1);
  assert.deepEqual(reading.fallback,[]);
  const printed=join(out,"plain",key,"review.txt");
  const original=read(printed);
  try {
    writeFileSync(printed,original.replace("ANALYZED","PRESERVED"));
    run("read",[key],/AssertionError/);
  } finally { writeFileSync(printed,original); }
  const previous=join(out,"pair",key,"previous.gamma");
  rejectAfter([previous],()=>writeFileSync(previous,read(previous)+"\n"));
  rejectAfter([manifest],()=>{ rows[0].kind="policy"; save(manifest,rows); });
  const report=join(out,"single",key,"audit/report.json");
  rejectAfter([report],()=>writeFileSync(report,read(report)+"\n"));
  function alter(mode,change,reason) {
    const path=join(out,mode,key,"audit/report.json"),meta=join(out,mode,key,"run.json");
    rejectAfter([path,meta],()=>{
      const data=load(path),run=load(meta);
      change(data,run);
      save(path,data);
      run.sha256=digest(read(path));
      save(meta,run);
    },reason);
  }
  const sample=load(report);
  const keep=fingerprints(sample), keys=Object.keys(keep);
  assert(keys.some(k=>JSON.parse(k)[0]==="event"));
  delete sample.evidence.eventCoverage;
  assert(!Object.keys(fingerprints(sample)).some(k=>JSON.parse(k)[0]==="event"));
  delete sample.evidence.currentInduction;
  assert.deepEqual(fingerprints(sample),{});
  alter("single",(_,run)=>run.args=run.args.filter(a=>a!=="--recover"));
  alter("single",data=>delete data.evidence.recovery);
  alter("pair",data=>delete data.evidence.proof);
  alter("pair",(data,run)=>{data.status="changed";run.exit=1;},/Missing difference/);
  alter("single",(data,run)=>{data.status="failed";run.exit=1;},/Need confirmed failure/);
});

test("compare only to the exact predecessor and separate coverage from changed claims",()=>{
  const key=JSON.stringify(["read","v1","Checking"]);
  const previous={sourceSHA256:"a",previousSHA256:"a",group:"good",brief:"summary",facts:{[key]:"first"}};
  const change={...previous,sourceSHA256:"b",group:"fault"};
  const rows=[previous,change,
    {...change,previousSHA256:"missing"},{...change,brief:"summary "},
    {...change,facts:{}},{...change,facts:{[key]:"second"}},
    {...previous,sourceSHA256:"c",previousSHA256:"c",facts:{}},
    {...change,previousSHA256:"c",facts:{}}];
  const {fault:{examples,...counts},...other}=overlap(rows);
  assert.deepEqual(other,{});
  assert.deepEqual(counts,{pairs:5,identical:4,changedFact:1,coverageOnly:1,
    sameFacts:1,empty:1,families:{read:1}});
  assert.deepEqual(examples.map(x=>x.changes),[[],[],["read"],[]]);
});

test("a changed line number or fallback cannot earn credit for showing a missed difference",()=>{
  const before={brief:"old",view:"age > 10 L15",sourceSHA256:"a",previousSHA256:"a",group:"good"};
  const after={...before,sourceSHA256:"b",group:"fault"};
  const r=compareReadings([before,after,{...after,sourceSHA256:"c",view:"age > 10 L16"},
    {...after,sourceSHA256:"d",view:"age > 11 L16"},
    {...after,sourceSHA256:"e",view:null,status:"invalid"},
    {...after,sourceSHA256:"f",brief:"changed",view:"age > 11 L16"}]);
  const {examples,...counts}=r.groups.fault;
  assert.equal(examples.length,3);
  assert.deepEqual(counts,{pairs:5,sameBrief:4,bothViews:4,sameView:1,fallback:1,
    hiddenInBrief:3,visibleInView:1,onlyLocation:1});
  assert.equal(r.fallback.length,1);
});
