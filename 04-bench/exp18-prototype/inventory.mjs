// A reproducible path ledger. Imports establish reachability only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { root } from "./run.mjs";

const base="abd20a5f", dir="compiler/bin/";
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8"}).trimEnd().split("\n");
const read=name=>readFileSync(join(root,name),"utf8");
const files=name=>readdirSync(join(root,name),{recursive:true,withFileTypes:true})
  .filter(d=>d.isFile()).map(d=>posix.relative(root,join(d.parentPath,d.name)));
const tracked=path=>/^compiler\/bin\/(model|core)\/.+\.mjs$/.test(path);
const baseline=git("ls-tree","-r","--name-only",base,dir).filter(tracked);
assert.deepEqual(["model","core"].map(s=>baseline.filter(p=>p.startsWith(dir+s+"/")).length),[610,69]);
const modules=files(dir).filter(p=>p.endsWith(".mjs")).sort();
const now=modules.filter(tracked);
const all=[...new Set([...baseline,...now])].sort();
const changed=new Set(git("diff","--name-only",base,"--",dir));
const ledger=readFileSync(new URL("inventory.md",import.meta.url),"utf8");
const families=new Map();
for(const section of ledger.split(/^## /m).slice(1)) {
  const [name]=section.split("\n");
  const [,folder,stems]=section.match(/^```text (core|model)\n([^`]+)\n```$/m)??[];
  assert.ok(stems,name);
  for(const stem of stems.trim().split(/\s+/)) {
    const path=dir+folder+"/"+stem+".mjs";
    assert.ok(!families.has(path),"Double entry "+path);
    families.set(path,name);
  }
}
assert.deepEqual([...families.keys()].sort(),all,"Unaccounted paths");
const removed=baseline.filter(p=>!now.includes(p));
assert.deepEqual(removed,[dir+"model/evaluations.mjs"]);
assert.deepEqual(now.filter(p=>!baseline.includes(p)).sort(),[
  ...["commits","integers","loops","preservation","solver","source","terms"].map(n=>dir+"core/"+n+".mjs"),
  dir+"model/evaluation-certificate.mjs"
]);

const edges=new Map();
for(const file of modules) {
  const refs=[...read(file).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[\w./-]+\.mjs)["']/g)];
  // Worker processes and generated runtime bindings use module URLs.
  for (const [expr] of read(file).matchAll(/new URL\([^\n]+import\.meta\.url\)/g))
    refs.push(...expr.matchAll(/["'](\.{1,2}\/[\w./-]+\.mjs)["']/g));
  const imports=refs.map(([,name])=>posix.normalize(posix.join(dirname(file),name)));
  for(const next of imports) assert.ok(modules.includes(next)||next==="compiler/tlc.mjs",file+" -> "+next);
  edges.set(file,imports.filter(f=>f.startsWith(dir)));
}
// These command dispatches and compiler bridges are the entry points.
// In particular, a test importing a file does not justify retaining it.
const entries=["core","review","compare","refine","recover","audit","compose","observe","outcomes","run",
  "model/verify-evaluations","model/witness-exclusions","model/witness-replay"];
const callers=new Map(now.map(f=>[f,[]]));
for(const entry of entries) {
  const visited=new Set(), todo=[dir+entry+".mjs"];
  while(todo.length) {
    const file=todo.pop();
    if(visited.has(file)) continue;
    visited.add(file);
    callers.get(file)?.push(entry);
    todo.push(...edges.get(file));
  }
}
const dead=now.filter(f=>!callers.get(f).length);
assert.deepEqual(dead,[],"Missing command dependency");
const production=[...modules,...files("compiler/src").filter(p=>p.endsWith(".rs"))];
const markers=/\b(?:Payout|Warehouse|ApprovalExpired|ApprovalTimedOut|Bank\.(?:post|lookup|approve)|Ledger\.record|Storage\.(?:watch|write)|Catalog\.publish|Station\.stop|payment_id|item\.posting|binary_search|lower_bound|find_receipt|resolve_post|same_door)\b/i;
const stale=/__(?:event|receipt|observation|exchange)-plan\b|\bmodel\/evaluations\.mjs/;
const literals=[],routes=[],direct=[];
for(const f of production) {
  const text=read(f);
  if(markers.test(text)) literals.push(f);
  if(stale.test(text)) routes.push(f);
  if(f.endsWith(".mjs") && /\b(?:spawnSync|execFileSync|invoke)\(["']z3["']/.test(text)) direct.push(f);
}
assert.deepEqual(routes,[],"Retired entry point");
assert.deepEqual(direct,[dir+"core/solver.mjs"],"Unshared Z3 invocation");
assert.deepEqual(literals,[],"Review application identifiers");
const rows=all.map(path=>({
  path, disposition:!now.includes(path)?"removed":!baseline.includes(path)?"new":
    changed.has(path)?"revised":"retained",family:families.get(path),commands:callers.get(path)??[]
}));
if(process.argv.includes("--paths")) {
  console.log("file\tdisposition\tfamily\tentry points");
  for(const r of rows) console.log([r.path,r.disposition,r.family,r.commands.join(",")].join("\t"));
} else {
  const count=label=>rows.filter(r=>r.disposition===label).length;
  console.log(JSON.stringify({base,baseline:baseline.length,now:now.length,
    revised:count("revised"),retained:count("retained"),removed,added:count("new"),
    families:new Set(families.values()).size,dead,routes,literals,direct,
    reviewOnly:rows.filter(r=>r.commands.length===1 && r.commands[0]==="review").length},null,2));
}
