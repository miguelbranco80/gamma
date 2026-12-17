import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { replyRegions, replyRegionLines } from "../../compiler/bin/model/reply-regions.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";

import { tmpdir } from "node:os";

const root=resolve(import.meta.dirname);
const fresh=resolve(process.argv[2]);
const bytes=readFileSync(join(root,"freeze.json"));
assert.equal(hash(bytes),"9340cfd1991d91a1685be1f79deb3d2bc434a73da4c6133892610113b40fa500");
const {applications,inputs}=JSON.parse(bytes);
assert.equal(hash(readFileSync(join(root,"cases.sql"))),inputs["cases.sql"]);
const compiler=resolve(root,"../../compiler/bin/gamma");
const db=new DatabaseSync(":memory:");
db.exec(readFileSync(join(root,"cases.sql"),"utf8"));
const rows=db.prepare("SELECT * FROM expectations WHERE observation IN ('match','other') AND withdrawal!='lab' ORDER BY id").all();
const sweep=db.prepare(`WITH RECURSIVE
    hi(seed,limitVal) AS (VALUES(0,140),(1,120)),
    pair(other) AS (VALUES(0),(1)),
    readings(wet) AS (VALUES(0) UNION ALL SELECT wet+1 FROM readings WHERE wet<1000)
    SELECT seed,other,wet,
      CASE WHEN other THEN 'Hold' WHEN wet>limitVal THEN 'Dry' ELSE 'Yard.reserve' END AS want
    FROM hi CROSS JOIN pair CROSS JOIN readings`).all();
assert.equal(sweep.length,4004);
console.log({cases:rows.length,sweep:sweep.length});
const scratch=mkdtempSync(join(tmpdir(),"gamma-measures-"));
process.on("exit",()=>rmSync(scratch,{recursive:true,force:true}));
let reference;
for (const [name,bad,allBad] of [["base",0,0],["R01",10,1],["R06",0,0],["R08",0,0],["R10",4,1001],["R14",0,0]]) {
  const path=resolve(fresh,name,"main.gamma");
  assert.equal(hash(readFileSync(path)),applications[name].sha256);
  assert.equal(hash(readFileSync(join(fresh,name,"differences.json"))),applications[name].differences);
  const {bindings:{intakeMachine:m},digest}=await compile(compiler,path);
  const started=performance.now();
  const out=mkdtempSync(join(scratch,name+"-"));
  const report=replyRegions(compiler,path,digest,out);
  const elapsed=Math.round(performance.now()-started);
  assert.equal(report.status,"analyzed",report.error);
  const [{status,claim,proof}]=report.rows;
  assert.equal(status,"proved");
  const script=readFileSync(join(out,proof.file),"utf8");
  assert.equal(hash(script),proof.digest);
  const replay=spawnSync("z3",["-in","-smt2"],{input:script,encoding:"utf8"});
  assert.equal(replay.status,0);
  assert.deepEqual(replay.stdout.trim().split(/\r?\n/),proof.expected);
  const lines=replyRegionLines(report,digest,3);
  assert.equal(lines.length,name==="R10" ? 3 : 2);
  if (!reference) reference=lines;
  if (!bad) assert.deepEqual(lines,reference);
  else assert.notDeepEqual(lines,reference);
  assert.deepEqual(claim.tests,[{a:"input.lot",op:"==",b:"start.lot"},{a:"start.seed",op:"==",b:true}]);
  assert.equal(claim.measure,"input.tenths");
  function predict(same,seed,wet) {
    const group=claim.cases.filter(({bits:[matches,flag]})=>
      (matches===null || matches===same) && (flag===null || flag===Boolean(seed)));
    assert.equal(group.length,1);
    const action=group[0].bands.find(b=>b.through===undefined || wet<=b.through);
    return action.queue ?? action.stop;
  }
  const store=new SqliteGammaStore({dbPath:":memory:",bootId:"grain",nowMs:()=>0});
  const failures=[];
  let observed=0;
  function check(id,start,payload,retry,want) {
    store.createInstance(m,id,start);
    const pending=()=>store.claimPendingOutbox(id,0,m.protocol.command);
    function answer(tag,payload) {
      const [c,...other]=pending();
      assert.equal(other.length,0);
      assert.equal(c.kind,"Lab.test");
      const evt={kind:"Lab.test::"+tag,attemptId:c.attemptId,claimGen:c.claimGen,...(payload && {payload})};
      assert.equal(store.dispatchEvent(m,id,evt).accepted,true);
    }
    if (retry) answer("TimedOut");
    answer("Measured",payload);
    const post=pending();
    const tag=store.getState(id).state.tag;
    assert.ok(post.length===1 ? tag==="Reserving" : post.length===0 && m.terminalTags.has(tag));
    const actual=post[0]?.kind ?? tag;
    const shown=predict(start.lot===payload.lot,start.seed,payload.tenths);
    assert.equal(actual,shown,id);
    observed++;
    return shown!==want;
  }
  for (const row of rows) {
    const start={lot:row.lot,bin:row.bin,kg:row.kg,seed:!!row.seed};
    const payload={lot:row.observation==="match" ? row.lot : "NEIGHBOR",tenths:row.wet};
    if (check(String(row.id),start,payload,row.retry,row.route==="Reserve" ? "Yard.reserve" : row.route)) failures.push(row.id);
  }
  assert.equal(failures.length,bad);
  const expected=JSON.parse(readFileSync(join(fresh,name,"differences.json"),"utf8"));
  assert.deepEqual(failures,expected.map(x=>x.id));
  let mismatches=0;
  for (const {seed,other,wet,want} of sweep) {
    const start={lot:"A",bin:"B",kg:201,seed:!!seed};
    const payload={lot:other ? "C" : "A",tenths:wet};
    if (check("sweep-"+observed,start,payload,wet%2,want)) mismatches++;
  }
  assert.equal(mismatches,allBad);
  store.close();
  console.log(name,{elapsed,observed,failures,mismatches,claim:hash(JSON.stringify(claim)).slice(0,8)});
  console.log(lines.join("\n"));
}
db.close();
