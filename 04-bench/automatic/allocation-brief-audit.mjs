// Measure how much of a change survives the first page, with no
// reference or expected behavior supplied to the compiler.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {allocationBrief} from "../../compiler/bin/model/allocation-brief.mjs";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines} from "../../compiler/bin/model/decisions.mjs";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {gamma} from "./choice-cases.mjs";
import {programs} from "../exp13-radio/edits.mjs";
import {applyEdit,edits} from "../exp14-split/edits.mjs";

const root=process.argv[2];
assert.ok(root,"Pass a directory for the original inputs and review evidence");
const load=name=>readFileSync(new URL("../"+name+".gamma",import.meta.url),"utf8");
const workshop=load("exp14-split/workshop");
const read=path=>readFileSync(path,"utf8");

for (const group of [
  programs(load("exp13-radio/original")),
  [{id:"workshop",source:workshop},...edits.map(e=>({id:e[0],kind:e[1],source:applyEdit(workshop,e)}))],
]) {
  const reports=new Map();
  for (const {id,source} of group) {
    const dir=join(root,id), file=join(dir,"app.gamma"), out=join(dir,"audit");
    if (!existsSync(dir)) {
      mkdirSync(dir,{recursive:true});
      writeFileSync(file,source,{flag:"wx"});
      execFileSync(gamma,["review",file,"--brief","--out",out],{encoding:"utf8",timeout:180000});
    }
    assert.equal(read(file),source,id);
    const report=JSON.parse(read(join(out,"report.json")));
    const {digest}=inductionPlan(gamma,file);
    const body=allocationBrief(report,digest);
    assert.ok(body.length>0 && body.length<=12,id);
    assert.deepEqual(brief(report).split("\n").slice(1,-1),body.map(s=>"  "+s),id);
    const table=decisionLines(report);
    assert.ok(table.length && table.every(x=>x.length<=128),id);
    reports.set(id,body.join("\n"));
  }
  const [base,...others]=group;
  // This pins only the distinctions these two families exercise.
  // Equal text is not evidence that arbitrary programs are equivalent.
  for (const {id,kind} of others)
    assert.equal(reports.get(id)===reports.get(base.id),["control","equivalent"].includes(kind),id);
  const distinct=new Set(reports.values()).size;
  assert.equal(distinct,1+others.filter(x=>!["control","equivalent"].includes(x.kind)).length);
  console.log(base.id,{programs:reports.size,distinct,lines:[...reports.values()].map(s=>s.split("\n").length)});
}
