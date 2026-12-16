// Give only short.txt or full.txt to a reader. Hash filenames again so
// neither source order nor the study's labels need appear in the text.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brief } from "../../compiler/bin/model/brief.mjs";

assert.equal(process.argv.length,5,"node reader.mjs FIELD_DIR RADIO_DIR NEW_DIR");
const [,,field,radio,dir]=process.argv;
const hash = s=>createHash("sha256").update(s).digest("hex");
const read = p=>readFileSync(p,"utf8");
const items=[];
for (const root of [field,radio]) {
  const inputs=join(root,"single");
  const names=readdirSync(inputs);
  assert.equal(names.length,root===field?32:17);
  for (const name of names) {
    const folder=join(inputs,name);
    const digest=hash(read(join(folder,"app.gamma")));
    assert.equal(name,root===field?digest:digest.slice(0,8));
    const code=hash("inspection|"+digest).slice(0,7);
    const report=JSON.parse(read(join(folder,"proof/report.json")));
    assert.deepEqual(report.files,["app.gamma"]);
    const full=read(join(folder,"review.txt")).trimEnd();
    assert.ok(full.startsWith(report.status.toUpperCase()+" app.gamma"));
    items.push({code,digest,short:brief(report),full});
  }
}
items.sort((a,b)=>a.code.localeCompare(b.code,"en"));
assert.equal(new Set(items.map(x=>x.code)).size,49);
mkdirSync(dir);
for (const style of ["short","full"]) {
  const lines=items.map(x=>x[style].split("\n").length);
  const text=items.map(x=>"== "+x.code+" ==\n"+x[style]).join("\n\n")+"\n";
  writeFileSync(join(dir,style+".txt"),text);
  console.log(style,hash(text),{lines:lines.reduce((x,y)=>x+y),max:Math.max(...lines)});
}
writeFileSync(join(dir,"index.json"),JSON.stringify(items.map(({code,digest})=>({code,digest})),null,2)+"\n");
