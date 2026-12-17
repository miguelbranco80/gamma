// Compare two ways of reading the very same evidence. A visible change
// need not be meaningful. A fallback is a summary, never a decision view.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdirSync,readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {brief} from "../../compiler/bin/model/brief.mjs";
import {decisionLines,decisions} from "../../compiler/bin/model/decisions.mjs";
import {digest} from "./subjects.mjs";

const read=file=>readFileSync(file,"utf8");
const write=(file,data)=>writeFileSync(file,data,{flag:"wx"});
const lines=s=>s.split("\n").length;
const size=values=>{
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted.length?{min:sorted[0],middle:sorted[Math.floor((sorted.length-1)/2)],max:sorted.at(-1)}:null;
};

export function compareReadings(rows) {
  const known=new Map(rows.filter(r=>r.group==="good").map(r=>[r.sourceSHA256,r]));
  const groups={};
  for (const r of rows) {
    const old=known.get(r.previousSHA256);
    if (!old || old.sourceSHA256===r.sourceSHA256) continue;
    const g=groups[r.group]??={pairs:0,sameBrief:0,bothViews:0,sameView:0,fallback:0,
      hiddenInBrief:0,visibleInView:0,onlyLocation:0,examples:[]};
    g.pairs++;
    const same=old.brief===r.brief;
    if (same) g.sameBrief++;
    if (!old.view || !r.view) { g.fallback++; continue; }
    g.bothViews++;
    const identical=old.view===r.view;
    if (identical) g.sameView++;
    // Diagnostic only. Keep the exact text as the primary comparison.
    // Removing line labels can also hide part of a string literal.
    const strip=s=>s.replace(/\bL\d+\b/g,"L#").replace(/\s+/g," ");
    const location=!identical && strip(old.view)===strip(r.view);
    if (location) g.onlyLocation++;
    if (same) {
      g.hiddenInBrief++;
      if (!identical && !location) g.visibleInView++;
    }
    if (identical || location || same) g.examples.push({app:r.app,id:r.id,label:r.label,same,identical,location});
  }
  const shown=rows.filter(r=>r.view);
  return {programs:rows.length,views:shown.length,
    fallback:rows.filter(r=>!r.view).map(({app,id,status})=>({app,id,status})),
    length:{brief:size(shown.map(r=>lines(r.brief))),view:size(shown.map(r=>lines(r.view)))},groups};
}

export function readings(mode,{selected,generated,out,gamma,exits,fingerprint,total}) {
  const rows=[];
  for (const row of selected) {
    const {app,id,singleRecovery:extra}=row;
    // 75 of the historical singles requested recovery, which cannot be
    // combined with --decisions. Rerun those without recovery. The rest
    // are already ordinary one-file reviews and can be rendered directly.
    if (mode==="plain" && !extra) continue;
    const cwd=join(out,extra?"plain":"single",app,id);
    const args=["review","app.gamma",...extra?["--decisions"]:[],"--out","proof"];
    const reportFile=join(cwd,"proof","report.json"), meta=join(cwd,"run.json");
    const source=generated.get(app+"/"+id).source;
    const input=join(cwd,"app.gamma"), transcript=join(cwd,"review.txt");
    if (mode==="plain") {
      mkdirSync(join(out,"plain",app),{recursive:true});
      mkdirSync(cwd);
      write(input,source);
      const run=spawnSync(gamma,args,{cwd,encoding:"utf8",timeout:300000,maxBuffer:16<<20});
      write(transcript,run.stdout??"");
      write(join(cwd,"stderr.txt"),run.stderr??"");
      assert.ifError(run.error);
      assert.equal(run.signal,null,run.stderr);
      write(meta,JSON.stringify({args,exit:run.status,sha256:digest(read(reportFile))})+"\n");
    }
    assert.equal(read(input),source);
    const raw=read(reportFile), report=JSON.parse(raw);
    assert.equal(report.schema,1);
    assert.deepEqual(report.files,["app.gamma"]);
    const {status,evidence:e}=report;
    assert(Object.hasOwn(exits,status) && !e.recovery);
    assert.deepEqual(JSON.parse(read(meta)),{args,exit:exits[status],sha256:digest(raw)});
    if (extra) assert.equal(read(transcript),decisions(report,"proof")+"\n");
    const view=decisionLines(report);
    if (view.length) {
      assert.equal(status,"analyzed");
      assert.equal(e.currentExecutions.status,"sampled");
      assert.equal(e.currentExecutions.program.digest,e.currentInduction.digest);
    }
    rows.push({...row,status,brief:brief(report),view:view.length?decisions(report):null});
    if (mode==="plain") console.log("plain",app,id,status,view.length?"view":"fallback");
  }
  assert(rows.length,"No selected reports");
  if (mode==="read") console.log(JSON.stringify({fingerprint,complete:rows.length===total,
    ...compareReadings(rows)},null,2));
}
