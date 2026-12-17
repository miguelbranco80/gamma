// Reassemble the sealed sources in a disposable folder so that the
// normal example inventory contains one census, not all its mutations.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {apply,edits} from "./key.mjs";

const read=path=>readFileSync(new URL(path,import.meta.url),"utf8");
const hash=s=>createHash("sha256").update(s).digest("hex");
const ledger=read("SHA256SUMS");
assert.equal(hash(ledger),"cf03f82250930b8dc9c20be73103d85a3d0c57914b0721e0ffceda9073e492ba");
const files={"README.md":read("AUTHOR.md")};
for (const name of ["2026-12-17-paired-counts.md","atlas.mjs","generate.mjs","histories.mjs",
  "key.mjs","run.mjs","packet/BRIEF.md","packet/baseline.gamma"]) files[name]=read(name);
for (const edit of edits) files["packet/"+edit.id+".gamma"]=apply(files["packet/baseline.gamma"],edit);
const expected=ledger.trimEnd().split("\n").map(line=>line.split("  "));
assert.deepEqual(expected.map(([,path])=>path).sort(),Object.keys(files).sort());
for (const [digest,path] of expected) assert.equal(hash(files[path]),digest,path);

if (process.argv[2]==="packet") {
  const packet=Object.entries(files).filter(([name])=>name.startsWith("packet/"));
  process.stdout.write(JSON.stringify({files:Object.fromEntries(packet.map(([k,v])=>[k.slice(7),v])),
    affected:Object.fromEntries(edits.map(e=>[e.id,e.affected]))}));
} else {
  const dir=mkdtempSync(join(import.meta.dirname,"../.field-trial-"));
  try {
    mkdirSync(join(dir,"packet"));
    for (const [name,source] of Object.entries(files)) writeFileSync(join(dir,name),source);
    const exec=args=>execFileSync(process.execPath,args,{cwd:dir,encoding:"utf8",timeout:240000});
    assert.match(exec(["generate.mjs","--check"]),/Packet matches generator/);
    const args=process.argv.slice(2);
    const result=exec(["run.mjs",...args]);
    if (!args.length) assert.match(result,/Passed 736 SQLite histories across 21 builds and 2 host controls/);
    process.stdout.write(result);
  } finally {rmSync(dir,{recursive:true});}
}
