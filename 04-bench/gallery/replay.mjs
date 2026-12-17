// Reassemble the author's frozen inputs in a temporary directory.
// The original runner checks its own files and compiles each edited copy.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {apply,key} from "./recipe.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const hash=s=>createHash("sha256").update(s).digest("hex");
const seal=read("SHA256SUMS"), ledger=read("observations.json");
assert.equal(hash(seal),"fb8f23494a844dea246014f5704e3b22d9807a9e0904035c09210e6b246d6f9c");
assert.equal(hash(ledger),"7fb80faa182d711405ebe0129a38775e867b5306fe49c59435f7be52e9f75d74");
const files=Object.fromEntries("packet/BRIEF.md packet/baseline.gamma examples.mjs gallery.mjs host.mjs run.mjs recipe.mjs".split(" ").map(p=>[p,read(p)]));
const controls=JSON.parse(ledger);
assert.deepEqual(controls.baseline,[]);
assert.equal(Object.keys(controls).length,23);
const sources=key.filter(e=>e.file==="source");
assert.equal(sources.length,20);
for (const edit of key) {
  const failures=controls[edit.id];
  assert.ok(edit.prediction==="same" ? !failures.length : failures.includes(edit.witness),edit.id);
  if (edit.file==="source") files["packet/"+edit.id+".gamma"]=apply(files["packet/baseline.gamma"],edit);
}
assert.equal(Object.keys(files).sort().map(path=>hash(files[path])+"  "+path+"\n").join(""),seal);
if (process.argv[2]==="packet") {
  const inputs=Object.entries(files).filter(([path])=>path.startsWith("packet/"));
  process.stdout.write(JSON.stringify(Object.fromEntries(inputs.map(([path,body])=>[path.slice(7),body]))));
} else {
  const dir=mkdtempSync(join(import.meta.dirname,".gallery-"));
  try {
    mkdirSync(join(dir,"packet"));
    for (const [name,body] of Object.entries({...files,SHA256SUMS:seal}))
      writeFileSync(join(dir,name),body,{flag:"wx"});
    const output=execFileSync(process.execPath,["--disable-warning=ExperimentalWarning",join(dir,"run.mjs")],
      {cwd:dir,encoding:"utf8",timeout:180000});
    const lines=output.trim().split("\n");
    const end=lines.pop();
    assert.equal(end,"23 configurations × 22 cases, 0 prediction discrepancies");
    assert.deepEqual(lines.map(s=>s.trimEnd()),Object.entries(controls).map(([id,names])=>
      id+(names.length?" different at "+names.join(", "):" all observations agree")));
    process.stdout.write(output);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
