// Reassemble the anonymous sources from the sealed author's packet.
// Verify the brief, predictions, runner, every edit and the unchanged host.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {key,apply} from "./recipe.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const hash=s=>createHash("sha256").update(s).digest("hex");
const ledger=read("SHA256SUMS");
assert.equal(hash(ledger),"0b1213714d86d4b7307bd94d103c552dd867adaf260d5279fbfc8695a3e5a2da");
const files={"README.md":read("AUTHOR.md")};
for (const name of ["histories.mjs","recipe.mjs","run.mjs","packet/BRIEF.md","packet/baseline.gamma"])
  files[name]=read(name);
for (const row of key) files["packet/"+row.id+".gamma"]=apply(files["packet/baseline.gamma"],row);
const expected=ledger.trimEnd().split("\n").map(line=>line.split("  "));
assert.deepEqual(expected.map(([,path])=>path).sort(),Object.keys(files).sort());
for (const [digest,path] of expected) assert.equal(hash(files[path]),digest,path);

if (process.argv[2]==="packet") {
  const packet=Object.entries(files).filter(([p])=>p.startsWith("packet/"));
  process.stdout.write(JSON.stringify(Object.fromEntries(packet.map(([p,s])=>[p.slice(7),s]))));
} else {
  // The author's unmodified runner locates the compiler two directories up.
  const dir=mkdtempSync(join(import.meta.dirname,"../.depot-"));
  try {
    mkdirSync(join(dir,"packet"));
    for (const [name,body] of Object.entries(files)) writeFileSync(join(dir,name),body);
    writeFileSync(join(dir,"SHA256SUMS"),ledger);
    // Log every disagreement before the author's assertion selects its
    // particular witness. Keep the original comparison and assertion.
    const marker="    if (edit.equivalent) {";
    assert.equal(files["run.mjs"].split(marker).length,2);
    writeFileSync(join(dir,"details.mjs"),files["run.mjs"].replace(marker,
      '    console.log(JSON.stringify([edit.id,differences.map(d=>d.history)]));\n'+marker));
    const args=process.argv.includes("--details")?["--details"]:[];
    const output=execFileSync(process.execPath,["details.mjs",...args],{cwd:dir,encoding:"utf8",timeout:180000});
    assert.match(output,/Baseline matched all 18 histories across five opens\./);
    assert.match(output,/All 6 rewrites matched\. All 14 source faults and both host faults produced the expected differences\./);
    const rows=output.split("\n").filter(s=>s.startsWith("[")).map(s=>JSON.parse(s));
    assert.equal(rows.length,22);
    const actual={baseline:[],...Object.fromEntries(rows)};
    assert.equal(Object.keys(actual).length,23);
    const observations=read("observations.json");
    assert.equal(hash(observations),"9d2d98fd53653a44b7363da195131edeeadd8ff3b5fd685a997a356f2275b99e");
    assert.deepEqual(actual,JSON.parse(observations));
    for (const s of output.trimEnd().split("\n")) if (!s.startsWith("[")) console.log(s);
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
