// Re-run today's single-file comparisons using earlier inputs as seeds.
// The checks receive no classifications, predecessor or other program.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {receiptContrast,receiptContrastLines} from "./receipt-selection.mjs";
import {intervalMultiples,intervalMultipleLines} from "../../compiler/bin/model/interval-contrast-multiples.mjs";
import {singleContrasts} from "../../compiler/bin/model/single-contrasts.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";

const dir=process.argv[2];
assert(dir,"Pass a directory produced by history.mjs plan and single");
const json=file=>JSON.parse(readFileSync(file));
const manifest=json(join(dir,"manifest.json"));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const compiler=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const checks=Object.fromEntries(singleContrasts.map(({key,check,lines})=>[key,[check,lines]]));
// Receipts already have their own live check. Recreate just those
// historical prefixes here without a second production search.
checks.receipt=[receiptContrast,receiptContrastLines];
const rows=[];
for (const {app,id,group,sourceSHA256,previousSHA256} of manifest) {
  const cwd=join(dir,"single",app,id), file=join(cwd,"app.gamma");
  const run=json(join(cwd,"run.json")), name=run.args.at(-1);
  assert(["audit","proof"].includes(name));
  const bytes=readFileSync(join(cwd,name,"report.json"));
  assert.equal(hash(bytes),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const {status,evidence:e}=JSON.parse(bytes);
  if (status!=="analyzed") continue;
  const digest=e.currentInduction.digest, row={app,id,group,previousSHA256};
  for (const [key,[check,explain]] of Object.entries(checks)) {
    const result=await check(compiler,file,digest,e);
    assert.notEqual(result?.status,"disagreement",file+" · "+result?.error);
    const lines=explain(result,digest);
    assert.deepEqual(explain(JSON.parse(JSON.stringify(result??null)),digest),lines);
    assert.equal(lines.length,result?.status==="sampled"?result.rows.length:0);
    // A proof that an interval is ordered has no contrasting pair.
    // Divisibility can still exclude a value. Count that separately,
    // even on intentional refusals. Never label it as a faulty edit.
    if (key==="interval" && result) {
      const m=await intervalMultiples(compiler,file,digest,{...e,intervalContrast:result});
      assert.notEqual(m?.status,"disagreement",file+" · "+m?.error);
      const text=intervalMultipleLines(m,digest);
      assert.deepEqual(intervalMultipleLines(JSON.parse(JSON.stringify(m??null)),digest),text);
      row.emptyMultiple=m?.status==="analyzed" && m.rows.some(x=>x.availability==="example");
      if (row.emptyMultiple) assert(text.length>0);
    }
    for (const line of lines) console.log(app,id,key,line);
    row[key]={status:result?.status??"outside",examples:lines.length};
  }
  rows.push(row);
}
for (const [group,part] of Object.entries(Object.groupBy(rows,r=>r.group))) {
  const count=rs=>({programs:rs.length,roots:new Set(rs.map(x=>x.previousSHA256)).size});
  const byCheck=Object.fromEntries(Object.keys(checks).map(key=>[key,Object.fromEntries(
    Object.entries(Object.groupBy(part,r=>r[key].status)).map(([s,rs])=>[s,count(rs)]))]));
  const any=part.filter(r=>Object.keys(checks).some(k=>r[k].examples));
  console.log(group,JSON.stringify({analyzed:count(part),...byCheck,any:count(any),emptyMultiple:count(part.filter(r=>r.emptyMultiple))}));
}
