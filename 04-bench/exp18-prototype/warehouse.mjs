import assert from "node:assert/strict";
import { mkdirSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { judge,variants } from "../exp16-transfer/stock/cases.mjs";
import { build,edit,trial,verify } from "./run.mjs";

const dir = trial("warehouse");
const program = readFileSync(new URL("warehouse.gamma",import.meta.url),"utf8");
const base = variants[0].source;
assert.ok(program.startsWith(base));
const checks = program.slice(base.length);
const properties = ["stock","ready","first_blank","second_blank",
  ...["reserve","cancel","ship"].flatMap(p=>["units","ticket","neighbor","answer"].map(f=>p+"_"+f))];
const names = properties.map(p=>"check/"+p);
const restock = edit(base,"fulfilled: book.fulfilled + old.units","available: book.available + old.units");
const falseCancel = edit(base,'stay Open(record(next, e.desk, old with { status: "Cancelled" }))',
  'stay Open(book with { result: "Cancelled" })');
const controls = [
  {id:"restock-shipment",source:restock,kind:"fault",failed:"ship_units"},
  {id:"false-cancel",source:falseCancel,kind:"fault",failed:"cancel_ticket"}
];
for (const v of [...variants,...controls]) {
  const folder = join(dir,v.id), bad = v.kind==="fault";
  const app = await build(folder,v.source+checks);
  const oracle = await judge(app,folder);
  assert.equal(!!oracle.failures.length,bad,v.id);
  const report = verify(folder,names,bad?"unverified":"met");
  const [subject] = report.subjects;
  const rows = new Map(subject.questions.map(q=>[q.id,q]));
  const failed = properties.filter(p=>rows.get("check/"+p)?.status!=="proved");
  const sites = subject.questions.filter(q=>q.kind==="evaluation");
  assert.equal(sites.length,subject.sites);
  assert.equal(subject.commitChecks.length,names.length);
  assert.ok(properties.every(p=>rows.get("check/"+p)?.coverage.length));
  assert.equal(!!failed.length,bad,v.id);
  if (!bad) assert.ok(sites.length && sites.every(q=>["proved","excluded"].includes(q.status)));
  if (v.failed) {
    assert.ok(failed.includes(v.failed));
    assert.equal(rows.get("check/stock").status,"proved");
  }
  console.log(v.id,oracle.ran,"scenarios,",sites.length,"sites,",failed.length?"unproved "+failed.join(", "):"all properties proved");
  if (v.kind==="original") {
    verify(folder,names,"met",true);
    // The machine cannot prevent a caller from displaying a different result.
    const host = {...app,warehouseViews:{v1:s=>({...app.warehouseViews.v1(s),result:"Cancelled"})}};
    const db = join(folder,"incorrect-host");
    mkdirSync(db);
    assert.ok((await judge(host,db)).failures.length);
  }
}
