// Check every received branch, rerun the certificate from disk and
// optionally invert one projected exit at a time. No owner obligations.
import assert from "node:assert/strict";
import {execFileSync,spawnSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {parseArgs} from "node:util";
import {inductionPlan} from "../../compiler/bin/model/induction.mjs";
import {checkSourceGuards} from "../../compiler/bin/model/guard-source.mjs";
import {checkDecisions,CoverageError} from "../../compiler/bin/model/decision-coverage.mjs";
import {hash} from "../../compiler/bin/model/load.mjs";
import {auditViews} from "./view-source-audit.mjs";
import {auditAssignments} from "./assignment-audit.mjs";

const gamma=resolve(import.meta.dirname,"../../compiler/bin/gamma");
const {positionals,values}=parseArgs({allowPositionals:true,options:{
  history:{type:"string"},mutate:{type:"boolean"},assignments:{type:"boolean"},views:{type:"boolean"},
  complete:{type:"boolean"},replies:{type:"boolean"}
}});
if (values.complete) values.assignments=values.views=values.replies=true;
const summary={plans:0,invalid:0,handlers:0,exits:0,checks:0,changed:0};
if (values.assignments) summary.assignments={fields:0,checked:0,inactive:0,open:0,answers:0,changed:0};
if (values.replies) summary.replies={fields:0,checked:0,inactive:0,open:0,answers:0,changed:0};
if (values.views) summary.views={pairs:0,checked:0,infeasible:0,noResult:0,open:0,unwritten:0,terminal:0,text:0,answers:0,changed:0};
function inspect(file,dir) {
  const p=inductionPlan(gamma,file,undefined,{guardOut:dir});
  const handlers=p.handlers.filter(h=>h.routes.length>1);
  const exits=handlers.flatMap(h=>h.routes);
  const {checked,branches,rows,proof}=JSON.parse(JSON.stringify(p.guards));
  assert.equal(branches,handlers.length,file);
  assert.equal(checked,branches,file);
  assert.equal(rows.length,branches,file);
  summary.plans++;
  summary.handlers+=handlers.length;
  summary.exits+=exits.length;
  let input;
  if (values.mutate || values.assignments) {
    input=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
    assert.equal(hash(input.source),p.digest);
    checkDecisions(input);
    assert.deepEqual(input.handlers,p.handlers);
  }
  if (values.assignments) auditAssignments(input,p.assignments,dir,values.mutate,summary.assignments);
  if (values.replies && p.handlers.some(h=>h.routes.some(r=>r.localReplies.length))) {
    const events=inductionPlan(gamma,file,p.digest,{events:true,replyOut:dir});
    const raw=JSON.parse(execFileSync(gamma,["__induction-plan",file],{encoding:"utf8",maxBuffer:16<<20}));
    assert.equal(hash(raw.source),p.digest);
    checkDecisions(raw);
    assert.deepEqual(raw.handlers,events.handlers);
    assert.deepEqual(raw.handlers.map(h=>h.routes.map(r=>r.localReplies.length)),
      p.handlers.map(h=>h.routes.map(r=>r.localReplies.length)));
    auditAssignments(raw,events.localReplyValues,dir,values.mutate,summary.replies,true);
    if (values.complete) assert.equal(events.localReplyValues.open,0,file+" has unexamined local replies");
  }
  if (values.views) auditViews(gamma,file,dir,p,values.mutate,summary.views);
  if (values.complete) {
    assert.equal(p.assignments.open,0,file+" has unexamined fields");
    assert.equal(summary.views.open,0,file+" has unexamined views");
    assert.equal(summary.views.noResult,0,file+" has a view without a successful result");
  }
  if (!branches) return;
  const path=join(dir,proof.file);
  assert.equal(hash(readFileSync(path)),proof.digest,file);
  const expected=handlers.flatMap(()=>["sat","unsat"]);
  assert.deepEqual(proof.expected,expected,file);
  const answers=execFileSync("z3",[path],{encoding:"utf8",timeout:15000}).trim().split(/\s+/);
  assert.deepEqual(answers,expected,file);
  summary.checks+=answers.length;
  if (!values.mutate) return;
  for (const h of input.handlers) if (h.routes.length>1) for (const r of h.routes) {
    const original=r.when;
    r.when="(not "+original+")";
    assert.throws(()=>checkSourceGuards(input),error=>error instanceof CoverageError &&
      error.message.startsWith("Solver branches disagree"),file+" L"+r.line);
    summary.changed++;
    r.when=original;
  }
}

function audit(file) {
  const dir=mkdtempSync(join(tmpdir(),"gamma-exits-"));
  try {inspect(file,dir);} finally {rmSync(dir,{recursive:true,force:true});}
}

for (const file of positionals) audit(file);
if (values.history) {
  const rows=JSON.parse(readFileSync(join(values.history,"manifest.json")));
  assert.equal(rows.length,191);
  assert.equal(new Set(rows.map(r=>r.sourceSHA256)).size,191);
  for (const r of rows) {
    const file=join(values.history,"single",r.app,r.id,"app.gamma");
    assert.equal(hash(readFileSync(file)),r.sourceSHA256);
    if (r.group==="static") {
      const result=spawnSync(gamma,["check",file],{encoding:"utf8"});
      assert.equal(result.status,1);
      assert.match(result.stderr+result.stdout,/error\[E\d+\]/);
      summary.invalid++;
    } else audit(file);
  }
  assert.equal(summary.invalid,2);
}
assert.ok(summary.plans>0,"Pass one or more programs or --history DIRECTORY");
if (values.mutate) assert.equal(summary.changed,summary.exits);
if (values.assignments && values.mutate) assert.equal(summary.assignments.changed,summary.assignments.checked);
if (values.replies && values.mutate) assert.equal(summary.replies.changed,summary.replies.checked);
if (values.views && values.mutate) assert.equal(summary.views.changed,summary.views.checked);
console.log(summary);
