// Independent expectations from the three authors. No compiler imports.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here=import.meta.dirname;
const gamma=resolve(here,"../../../compiler/bin/gamma");
const pin=(...keys)=>keys.flatMap(key=>["--require",key]);
const options={
  ferry:[],
  workshop:pin("peak/Printer.ticket/1"),
  festival:["--monotone-time",...pin("model/termination","peak/Booth.cue/1","issue/Booth.cue/before")]
};
const good={
  ferry:[18,8,14,65,18],
  workshop:[17,9,10,37,19],
  festival:[25,23,24,106,201]
};
const controls=[
  ["ferry","port + starboard <= total_limit","port <= total_limit",
    "total_full","send/Harbour.file/legal_filing","refuted"],
  ["ferry","voyage, m.port, m.starboard,","voyage, m.starboard, m.port,","seal_once"],
  ["workshop","cut_mm <= bar_mm - 50","cut_mm < bar_mm - 50",
    "exact_tail_and_duplicate_release","check/exact_fit","possible"],
  ["workshop","bar_mm - cut_mm, signed: false","bar_mm - cut_mm, signed: plan.signed",
    "stale_inspection_loses_in_both_orders","send/Printer.ticket/label","refuted"],
  ["workshop","enter Reconcile(plan)","enter Issued(plan)",
    "handoff_lost_after_pump","Inv_positive_reply","refuted"],
  ["workshop","Printer.ticket(serial, plan.pieces, plan.offcut_mm,","Printer.ticket(serial, 1, bar_mm - 123,",
    "exact_tail_and_duplicate_release"],
  ["festival","report.passed && report.cut == expected","report.passed",
    "stale_captions_for_previous_cut","check/approvals","possible"],
  ["festival","now >= lock_at { enter TooLate }\n      else if docket.picture.passed",
    "now > lock_at { enter TooLate }\n      else if docket.picture.passed",
    "second_check_at_lock","issue/Booth.cue/before","refuted"]
];

function invoke(dir,code,...args) {
  const p=spawnSync(gamma,args,{cwd:dir,encoding:"utf8",timeout:180000,maxBuffer:64<<20});
  assert.ifError(p.error);
  if (p.status!==code) console.error(dir,args.join(" "),p.stderr,p.stdout.slice(-1200));
  assert.equal(p.status,code);
  return p.stdout;
}
function ci(dir,code,args) {
  const r=JSON.parse(invoke(dir,code,"ci","app.gamma","--json",...args));
  assert.equal(r.status,code===0?"met":"unverified");
  assert.ok(r.verification.completed);
  return r;
}
function states(result) {
  const [unit]=result.verification.subjects;
  const progress=unit.temporal.results.find(q=>q.key.startsWith("Live_"));
  assert.ok(progress);
  return progress.graph.nodes;
}
function blocked(r,id,reason) {
  assert.ok(r.verification.failures.some(f=>f.id===id && f.reason===reason),
    JSON.stringify(r.verification.failures));
}
const trial=mkdtempSync(join(tmpdir(),"gamma-independent-"));
try {
  const pins={};
  for (const [app,expected] of Object.entries(good)) {
    const dir=join(here,app), out=join(trial,app);
    const result=ci(dir,0,[...options[app],"--out",out]);
    const {tests,verification}=result;
    assert.deepEqual(result.failures,[]);
    assert.equal(tests.status,"passed");
    const counts=[verification.required.length,tests.cases,tests.orders,tests.assertions,states(result)];
    assert.deepEqual(counts,expected);
    pins[app]=verification.required.toSorted();
    const replay=ci(dir,0,[...options[app],"--recheck",out]);
    assert.equal(replay.verification.recheck.status,"reproduced");
    assert.deepEqual(replay.tests,tests);
    console.log(app,"met and reproduced · requirements, tests, orders, assertions, states",counts);
  }

  // Preserve both unsuccessful versions. In each case SQLite alone passes.
  const early=ci(join(here,"festival/entry-timer"),1,
    ["--monotone-time",...pin("model/termination","peak/Booth.cue/1")]);
  assert.equal(early.tests.status,"passed");
  blocked(early,"calculations","conditional");
  assert.ok(early.verification.subjects[0].questions.some(q=>q.id==="eval/0/2" && q.status==="conditional"));
  const clock=ci(join(here,"festival"),1,[]);
  assert.equal(clock.tests.status,"passed");
  blocked(clock,"model/Live_resolves","counterexample");
  assert.deepEqual([states(early),states(clock)],[188,178]);
  console.log("festival · reproduced conditional entry alarm and clock regression");

  for (const [app,from,to,test,id,reason] of controls) {
    const dir=mkdtempSync(join(trial,"change-"));
    const source=readFileSync(join(here,app,"app.gamma"),"utf8");
    assert.equal(source.split(from).length,2,from);
    assert.notEqual(from,to);
    writeFileSync(join(dir,"app.gamma"),source.replace(from,to));
    for (const file of ["app.spec.gamma","app.test.gamma"])
      copyFileSync(join(here,app,file),join(dir,file));
    invoke(dir,0,"check","app.gamma");
    const result=ci(dir,1,options[app]);
    assert.deepEqual(result.verification.required.toSorted(),pins[app]);
    assert.equal(result.tests.status,"failed");
    assert.equal(result.tests.example.id,test);
    assert.match(result.tests.example.error,/Expected/);
    if (id) blocked(result,id,reason);
    else {
      assert.equal(result.verification.status,"met");
      assert.deepEqual(result.verification.failures,[]);
      assert.deepEqual(result.failures.map(f=>f.id),["test/"+test]);
    }
    console.log(app,"·",test,"·",id ? id+" "+reason+" and example failed" : "only the example failed");
  }
} finally { rmSync(trial,{recursive:true,force:true}); }
