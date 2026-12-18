// Revisit the 140 previous field/exit questions. The previous output
// chooses programs to audit, never a launch value or service answer.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {hash} from "../../compiler/bin/model/load.mjs";
import {requestEchoes} from "../../compiler/bin/model/request-echoes.mjs";
import {replyInfluence,checkedInfluence} from "../../compiler/bin/model/reply-influence.mjs";
import {influenceExamples} from "../../compiler/bin/model/reply-influence-run.mjs";

const [root,earlier]=process.argv.slice(2),bin=resolve(import.meta.dirname,"../../compiler/bin/gamma");
assert.ok(root && earlier,"Pass the single-file run and --continuations JSONL");
const json=f=>JSON.parse(readFileSync(f));
const manifest=json(join(root,"manifest.json"));
assert.equal(hash(JSON.stringify(manifest)),"332af93179f76d7aa5e7e55e051fa088e5ae01ca0171d8b8734347c342849154");
const selected=readFileSync(earlier,"utf8").trim().split("\n").map(JSON.parse).flatMap(x=>x.continuation?[x.continuation]:[]);
assert.equal(selected.length,140);
assert.equal(new Set(selected.map(c=>JSON.stringify([c.id,c.event,c.field]))).size,140);
const total={programs:0,rows:0,answers:0,selected:0,replays:0,observed:0,baseOnly:0,changedOnly:0,
  body:0,sibling:0,fixed:0,sharedAnswer:0,unchangedView:0,unchangedWriteAndView:0,sameBookedField:0};

for (const {app,id,sourceSHA256} of manifest) {
  const questions=selected.filter(x=>x.id===id && x.app===app);
  if (!questions.length) continue;
  const base=join(root,"single",app,id),file=join(base,"app.gamma"),run=json(join(base,"run.json"));
  const bytes=readFileSync(join(base,run.args.at(-1),"report.json"));
  assert.equal(hash(bytes),run.sha256);
  assert.equal(hash(readFileSync(file)),sourceSHA256);
  const digest=JSON.parse(bytes).evidence.currentExecutions.program.digest;
  const dir=mkdtempSync(join(tmpdir(),"gamma-influence-"));
  try {
    const echoes=await requestEchoes(bin,file,digest);
    assert.equal(echoes?.status,"analyzed",echoes?.error);
    const report=await replyInfluence(bin,file,digest,dir,echoes);
    assert.equal(report?.status,"analyzed",id+" "+report?.error);
    const rows=checkedInfluence(report,digest,dir);
    assert.deepEqual(rows,report.rows);
    const answers=execFileSync("z3",[join(dir,report.proof.file)],{encoding:"utf8",timeout:20000}).trim().split(/\s+/);
    assert.deepEqual(answers,report.proof.expected);
    const {results,stats}=await influenceExamples(bin,file,report,dir);
    assert.equal(hash(readFileSync(file)),sourceSHA256);
    total.programs++;
    total.rows+=rows.length;
    total.answers+=answers.length;
    total.replays+=stats.replays;
    const unused=new Set(results);
    for (const q of questions) {
      const [r,more]=rows.filter(r=>r.event===q.event && r.field===q.field && r.claims.store==="open");
      assert.ok(r && !more);
      total.selected++;
      const c=r.claims;
      const [op,extra]=Object.keys(c).filter(k=>k.endsWith(" presence")).map(k=>k.split(" ")[0]);
      assert.ok(op && !extra);
      assert.deepEqual([c.pair,c.viewNow,c[op+" now"]],["open","excluded","excluded"]);
      if (c.viewLater==="excluded") total.unchangedView++;
      const unchanged=c.viewLater==="excluded" &&
        ["presence","metadata","body"].every(k=>c[op+" "+k]==="excluded");
      if (unchanged) total.unchangedWriteAndView++;
      if (app==="dispatch" && q.field.startsWith("run.") && c[op+" field sent.quote."+q.field]==="excluded")
        total.sameBookedField++;
      const [example,other]=results.filter(x=>x.event===r.event && x.field===r.field && x.route===r.route);
      assert.ok(!other);
      if (example) {
        total.observed++;
        assert.ok(unused.delete(example));
        assert.equal(example.operation,op);
        assert.deepEqual(example.initial[0],example.initial[1]);
        assert.equal(c[op+" "+(example.output?"body":"presence")],"open");
        if (example.output) {
          assert.equal(example.output,q.observedAt);
          assert.equal(c[op+" presence"],"excluded");
          assert.equal(c[op+" only sent."+example.output],"open");
          assert.deepEqual(example.views[0],example.views[1]);
          total.body++;
        } else {
          assert.equal(c.viewLater,"open");
          assert.notDeepEqual(example.views[0],example.views[1]);
          if (example.writes[0]) total.baseOnly++;
          else total.changedOnly++;
        }
        if (example.prior.length) total.sibling++;
        if (example.fixed) total.fixed++;
        if (example.shared) total.sharedAnswer++;
      }
      assert.equal(!example,unchanged);
      console.log(JSON.stringify({app,id,previous:q.accept.handoff,event:r.event,field:r.field,route:r.route,claims:c,example}));
    }
    assert.equal(unused.size,0);
  } finally {rmSync(dir,{recursive:true,force:true});}
}
assert.deepEqual({...total,rows:0,answers:0},{programs:25,rows:0,answers:0,selected:140,replays:280,
  observed:139,baseOnly:135,changedOnly:1,body:3,sibling:6,fixed:2,sharedAnswer:1,
  unchangedView:3,unchangedWriteAndView:1,sameBookedField:90});
console.log(JSON.stringify(total));
