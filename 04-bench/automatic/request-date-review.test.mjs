import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { invoke } from "./bare.mjs";
import { example, gamma, parcel, fixed } from "./request-date-cases.mjs";

test("the brief distinguishes a minimum cutoff from a confirmed later handoff", t => {
  for (const source of [parcel,fixed]) {
    const { dir,file } = example(t,source);
    const run = invoke(dir,gamma,["review",file,"--brief","--out","evidence"]);
    assert.equal(run.status,0,run.stdout+run.stderr);
    const report = JSON.parse(readFileSync(join(dir,"evidence/report.json")));
    assert.equal(report.status,"analyzed");
    assert.equal(run.stdout,brief(report,"evidence")+"\n");
    const r = report.evidence.requestDates;
    assert.equal(r.program.digest,report.evidence.currentInduction.digest);
    if (source === parcel) {
      assert.match(run.stdout,/Desk.file on Start in Waiting · cutoff = min\(sent.card.inspect_by, sent.card.use_by\)/);
      assert.doesNotMatch(run.stdout,/test adapter called at/);
    } else {
      assert.match(run.stdout,/cutoff = sent.card.use_by/);
      assert.match(run.stdout,/Claim #1 at 60ms · test adapter called at sent.card.inspect_by/);
      assert.match(run.stdout,/and \d+ms in separate runs\. Cutoff/);
      const full = invoke(dir,gamma,["review",file]);
      assert.equal(full.status,0,full.stderr);
      assert.match(full.stdout,/Expired without handoff at sent.card.use_by/);
      assert.match(full.stdout,/test adapter called at sent.card.inspect_by/);
      const stale = structuredClone(report);
      stale.evidence.requestDates.program.digest = "older source";
      assert.doesNotMatch(brief(stale),/test adapter called at/);
    }
    r.rows[0].samples = [];
    assert.doesNotMatch(brief(report),/cutoff = /);
  }
});
