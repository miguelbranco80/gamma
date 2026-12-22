// Offline interface tests. The child process below is a model stand-in.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve,join } from "node:path";
import test from "node:test";

const cli=resolve(import.meta.dirname,"advise.mjs");
const sample={target:"spec",text:"witness complete: in Done",why:"Can anyone finish?",
  falsify:"Remove the completion step",assumptions:[]};
const source='module Example\nversion 1\nspec "rules.spec.gamma"\n';
function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),"advice-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  writeFileSync(join(cwd,"app.gamma"),source);
  writeFileSync(join(cwd,"rules.spec.gamma"),"local context only");
  function run(args,input="",code=0) {
    const p=spawnSync(process.execPath,[cli,...args],{cwd,input,encoding:"utf8",timeout:10000});
    assert.ifError(p.error);
    assert.equal(p.status,code,p.stderr+p.stdout);
    assert.deepEqual(readdirSync(cwd).sort(),["app.gamma","rules.spec.gamma"]);
    assert.equal(readFileSync(join(cwd,"app.gamma"),"utf8"),source);
    assert.equal(readFileSync(join(cwd,"rules.spec.gamma"),"utf8"),"local context only");
    return p.stdout;
  }
  return run;
}

test("only the named sources reach the model, and its reply has no authority",t=>{
  const run=fixture(t);
  assert.doesNotMatch(run(["prompt","app.gamma"]),/local context only/);
  const reply=JSON.stringify({proposals:[sample]});
  const result=JSON.parse(run(["suggest","stand-in","app.gamma","--",process.execPath,"-e",`
    const prompt=require("node:fs").readFileSync(0,"utf8");
    if (!prompt.includes("module Example") || prompt.includes("local context only")) process.exit(5);
    process.stdout.write(process.argv[1])
  `,reply]));
  assert.equal(result.status,"proposed");
  assert.equal(result.origin,"command");
  const another=JSON.parse(run(["suggest","later","app.gamma","rules.spec.gamma"],reply));
  assert.equal(another.origin,"supplied response");
  assert.equal(another.proposals[0].id,result.proposals[0].id);
  assert.notEqual(another.promptDigest,result.promptDigest);
  assert.equal(another.inputs.length,2);
});

test("a verdict, destination, command, failed model, or malformed answer never becomes advice",t=>{
  const run=fixture(t);
  const args=["suggest","stand-in","app.gamma"];
  for (const raw of ["", "{}", '{"proposals":[],"status":"met"}',
    ...[[sample,sample],[{...sample,target:"program"}],[{...sample,text:"run local-command"}],
      [{...sample,path:"app.gamma"}],[{...sample,assumptions:"always"}]].map(proposals=>JSON.stringify({proposals}))])
    assert.equal(run(args,raw,2),"");
  assert.equal(run([...args,"--",process.execPath,"-e","process.exit(9)"],"",2),"");
  // Syntactically plausible nonsense is still untrusted text.
  const response=JSON.stringify({proposals:[{...sample,text:"invariant incomplete:"}]});
  assert.equal(JSON.parse(run(args,response)).status,"proposed");
});
