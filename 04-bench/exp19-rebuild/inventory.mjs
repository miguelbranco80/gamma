// A source ledger, independent of the verifier. Run in a checkout with history.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";

const root=resolve(import.meta.dirname,"../.."), base="374f09b4", bin="compiler/bin/";
const git=(...args)=>execFileSync("git",args,{cwd:root,encoding:"utf8",maxBuffer:32<<20}).trimEnd();
const read=p=>readFileSync(join(root,p),"utf8");
const report={
  core:/^compiler\/bin\/core\/.*\.mjs$/,model:/^compiler\/bin\/model\/.*\.mjs$/,
  commands:/^compiler\/bin\/[^/]+\.mjs$/,templates:/^compiler\/bin\/.*\.(?:lean|in)$/,
  other:/^compiler\/(?:bin\/gamma|tlc\.(?:mjs|d\.mts))$/,rust:/^compiler\/src\/.*\.rs$/,
  runtime:/^runtime\/src\/.*\.ts$/,runtimeTests:/^runtime\/tests\/.*\.ts$/,
  advisor:/^advisor\/.*\.mjs$/,scripts:/^scripts\/.*\.mjs$/,
  bench:/^04-bench\/.*\.mjs$/,programs:/^04-bench\/.*\.gamma$/
};
const scope=["compiler","runtime","advisor","scripts","04-bench"];
function count(ref) {
  // grep -c counts nonempty and empty lines. Both sides use tracked files.
  const listing=git("grep","-c","-I","-e","^",...ref?[ref]:[],"--",...scope);
  const files=new Map(listing.split("\n").map(line=>{
    const i=line.lastIndexOf(":");
    return [line.slice(ref?ref.length+1:0,i),Number(line.slice(i+1))];
  }));
  return Object.fromEntries(Object.entries(report).map(([k,pattern])=>{
    const rows=[...files].filter(([f])=>pattern.test(f));
    return [k,{files:rows.length,lines:rows.reduce((sum,[,n])=>sum+n,0)}];
  }));
}

const old=count(base), now=count();
const folder=join(root,bin);
const files=readdirSync(folder,{recursive:true,withFileTypes:true})
  .filter(d=>d.isFile()).map(d=>posix.relative(root,join(d.parentPath,d.name))).sort();
const modules=files.filter(f=>f.endsWith(".mjs"));
const paths=modules.filter(p=>report.core.test(p)||report.model.test(p));
const tracked=git("ls-tree","-r","--name-only",base,"--",bin).split("\n")
  .filter(p=>report.core.test(p)||report.model.test(p));
assert.equal(tracked.length,686);
assert.equal(paths.length,now.core.files+now.model.files,"Check untracked verification files");
assert.ok(paths.length<=280,"Verification module budget exceeded");
assert.ok(now.core.lines+now.model.lines < old.core.lines+old.model.lines);
const before=new Set(tracked), after=new Set(paths);
const changed=new Set(git("diff","--name-only",base,"--",bin).split("\n"));
const rows=[...new Set([...tracked,...paths])].sort().map(path=>({
  path, disposition:!after.has(path)?"removed":!before.has(path)?"new":changed.has(path)?"revised":"unchanged"
}));

// Literal module imports, worker URLs and the Rust CLI bridges. Tests cannot
// make an unused production module reachable by importing it themselves.
const edges=new Map();
for (const file of modules) {
  const source=read(file);
  const refs=[...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.{1,2}\/[\w./-]+\.mjs)["']/g)];
  for (const [url] of source.matchAll(/new URL\([^\n]+import\.meta\.url\)/g))
    refs.push(...url.matchAll(/["'](\.{1,2}\/[\w./-]+\.mjs)["']/g));
  const imports=refs.map(([,name])=>posix.normalize(posix.join(dirname(file),name)));
  for(const next of imports) assert.ok(modules.includes(next)||next==="compiler/tlc.mjs",file+" -> "+next);
  edges.set(file,imports.filter(path=>path.startsWith(bin)));
}
const entries=["core","ci","test","review","compare","refine","recover","audit","compose","observe","outcomes","run",
  "model/verify-evaluations","model/witness-exclusions","model/witness-replay"];
const callers=new Map(modules.map(p=>[p,new Set()]));
for(const entry of entries) {
  const todo=[bin+entry+".mjs"];
  while(todo.length) {
    const file=todo.pop();
    const seen=callers.get(file);
    assert.ok(seen,file);
    if (seen.has(entry)) continue;
    seen.add(entry);
    todo.push(...edges.get(file));
  }
}
assert.deepEqual(modules.filter(p=>!callers.get(p).size),[],"Unreachable from the command line");
const production=[...modules,...git("ls-files","compiler/src").split("\n").filter(p=>p.endsWith(".rs"))];
const markers=/\b(?:Payout|Warehouse|ApprovalExpired|ApprovalTimedOut|Bank\.(?:post|lookup|approve)|Ledger\.record|Storage\.(?:watch|write)|Catalog\.publish|Station\.stop|payment_id|item\.posting|binary_search|lower_bound|find_receipt|resolve_post|same_door)\b/i;
const retired=/__(?:event|receipt|observation|exchange|input|launch|validator)-plan\b|__review-declared\b|\bmodel\/evaluations\.mjs/;
const direct=[];
for (const path of production) {
  const content=read(path);
  assert.doesNotMatch(content,markers,"Application identifier in "+path);
  assert.doesNotMatch(content,retired,"Retired route in "+path);
  assert.doesNotMatch(content,/\badvisor\b/i,"Unexpected Advisor dependency in "+path);
  if(path.endsWith(".mjs") && /\b(?:spawnSync|execFileSync|invoke)\(["']z3["']/.test(content)) direct.push(path);
}
assert.deepEqual(direct,[bin+"core/solver.mjs"]);
const sources=modules.map(read).join("\n");
for (const f of files.filter(p=>report.templates.test(p))) {
  // Each template has a literal loader. Test references do not count.
  assert.ok(sources.includes(posix.basename(f)),"Orphan template "+f);
}
assert.equal(git("diff","--name-only","c5069d2f","2ae8d9da","--","compiler","runtime"),"",
  "Compiler or runtime changed during the independent trials");
assert.equal(git("diff","--name-only",base,"--","scripts/core-checks.mjs","04-bench/exp16-transfer"),"",
  "Frozen requirements or transfer data changed");

if (process.argv.includes("--paths")) {
  console.log("file\tdisposition\tentry points");
  for (const {path,disposition} of rows) console.log([path,disposition,Array.from(callers.get(path)??[]).join(",")].join("\t"));
} else {
  const disposition=Object.fromEntries(["removed","new","revised","unchanged"].map(k=>[k,rows.filter(r=>r.disposition===k).length]));
  console.log(JSON.stringify({base,old,now,disposition,reachable:paths.length,solver:direct},null,2));
}
