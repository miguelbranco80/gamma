import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = readFileSync(new URL("../exp18-prototype/independent/cistern.gamma",import.meta.url),"utf8");
const body = source.slice(0, source.indexOf("checks {"));
const rules = source.slice(body.length);
const claim = "contract { invariant awake: always (in Monitoring) }";
const external = `spec Cistern {\n${rules}${claim}\n}`;
const include = 'spec "level.spec.gamma"\n';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),"gamma-spec-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  function write(file, text) { writeFileSync(join(cwd,file),text); }
  function run(...args) {
    const r = spawnSync(gamma,args,{cwd,encoding:"utf8",timeout:30000,maxBuffer:16<<20});
    assert.ifError(r.error);
    return r;
  }
  write("level.gamma",body+include);
  write("level.spec.gamma",external);
  return {cwd,write,run};
}

test("owner and inline declarations prove the same rules, including an actual faulty edit",t=>{
  const {write,run}=fixture(t);
  const verdict = (...args)=>run("verify","level.gamma","--core","--require","Inv_awake","--json",...args);
  function rows(r) {
    const report = JSON.parse(r.stdout);
    assert.equal(r.status,0,report.error ?? JSON.stringify(report.failures));
    const q=report.subjects[0].questions.filter(q=>q.id.startsWith("check/") || q.label==="awake");
    assert.equal(q.length,5);
    assert.ok(q.every(row=>row.status==="proved"));
    return q;
  }
  const archive=verdict("--out","proof");
  const side=rows(archive);
  assert.ok(side.every(q=>q.spec));
  assert.equal(verdict("--recheck","proof").status,0);
  write("level.spec.gamma",external+"\n// revised owner file\n");
  assert.notEqual(verdict("--recheck","proof").status,0);
  write("level.gamma",source+claim);
  const inline=rows(verdict());
  const results=q=>q.map(({id,status,trigger})=>[id,status,trigger]);
  assert.deepEqual(results(side),results(inline));
  for (const code of [source+claim, body+include]) {
    write("level.gamma",code.replace("percent >= 80","percent > 80"));
    const r=verdict();
    assert.equal(r.status,1,r.stderr);
    assert.ok(JSON.parse(r.stdout).failures.some(f=>f.id==="check/stop"));
  }
});

test("missing, mismatched, empty, code-bearing, duplicate or malformed companions fail closed",t=>{
  const {write,run}=fixture(t);
  const check=()=>run("check","level.gamma");
  for(const bad of [external.replace("Cistern","Elsewhere"),"spec Cistern {}",
    "spec Cistern { fn bad() -> Nat { 0 } }",external+" module Extra",external.replace("after.pumping","after.absent")]){
    write("level.spec.gamma",bad);
    const r=check();
    assert.notEqual(r.status,0,bad);
    assert.match(r.stderr,/level\.spec\.gamma/);
  }
  write("level.spec.gamma",external);
  for(const code of [source+include,body+include+include,body+include.replace("level","absent")]){
    write("level.gamma",code);
    assert.notEqual(check().status,0,code);
  }
});

test("companion, embedded contract and independent public policy have distinct origins",t=>{
  const {write,run}=fixture(t);
  write("level.gamma",body+include+'contract { assumes sensor: "One sample at a time" }');
  write("owner.policy","contract { invariant open: always (!is_terminal) }");
  const r=run("verify","level.gamma","--core","--policy","owner.policy","--require","Inv_open","--json");
  const report=JSON.parse(r.stdout);
  assert.equal(r.status,0,report.error ?? JSON.stringify(report.failures));
  const ds=report.subjects[0].declarations;
  assert.equal(ds.find(d=>d.name==="open").origin,"policy");
  assert.equal(ds.find(d=>d.name==="awake").spec,true);
  assert.equal(ds.find(d=>d.name==="sensor").spec,undefined);
});
