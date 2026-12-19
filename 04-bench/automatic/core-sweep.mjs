// Repeatable regression inventory. No policy, peer selection or release
// requirements. Keep counts by question and result, including omissions.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { complete } from "../../compiler/bin/core/analysis.mjs";
import { review } from "../../compiler/bin/core/review.mjs";

const root = resolve(import.meta.dirname,"../..");
const compiler = resolve(root,"compiler/bin/gamma");
const tracked = execFileSync("git",["ls-files","-z","04-bench/*.gamma"],{cwd:root,encoding:"utf8"});
const files = tracked.split("\0").filter(f=>f && /^\s*(machine|task)\s+/m.test(readFileSync(resolve(root,f),"utf8")));
const counts = {}, results = [];
for (const file of files) {
  const report = await review(compiler,resolve(root,file));
  const [u] = report.subjects;
  const summary = {file,status:report.status,failures:report.failures,sites:u?.sites,
    program:u?.program,inventory:u?.inventory,complete:!!u && complete(u),traces:u?.traces?.length ?? 0,rows:[]};
  for (const q of u?.questions ?? []) {
    const byKind = counts[q.kind] ??= {};
    byKind[q.status] = (byKind[q.status] ?? 0) + 1;
    summary.rows.push({id:q.id,status:q.status,line:q.line,reason:q.reason});
  }
  if (!summary.complete || !u?.compiled || report.status === "unverified") process.exitCode = 1;
  results.push(summary);
}
const total = key=>results.reduce((n,r)=>n+(r[key] ?? 0),0);
console.log(JSON.stringify({programs:files.length,sites:total("sites"),traces:total("traces"),counts,results},null,2));
