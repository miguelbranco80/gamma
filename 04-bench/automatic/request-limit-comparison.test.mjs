import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { shortRequestLimits,shortLimitChange } from "../../compiler/bin/model/request-limit-text.mjs";
import { brief } from "../../compiler/bin/model/brief.mjs";
import { inductionChanges } from "../../compiler/bin/model/induction-text.mjs";
import { sourceFacts, recheckRequestLimits } from "../../compiler/bin/model/induction.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const tiles = `module Tiles
version 1
fn spare(n: Nat) -> Nat { if n > 8 { n - 8 } else { 0 } }
external Mill { send readonly price(size: Nat, timeout: Duration) -> Quote | TimedOut }
states v1 { Pricing terminal Done }
machine Tiles(limit: Nat, width: Nat) uses Mill {
  init() => {
    if limit > 8 {
      let cap = spare(limit)
      let n = if width < cap { width } else { cap }
      send Mill.price((n / 6) * 6, timeout: 3s)
      enter Pricing
    } else { enter Done }
  }
  state Pricing { on Mill.price::{Quote | TimedOut} => enter Done }
}`;

test("check implications in both directions and distinguish an inference gap from a behavior change", t => {
  const dir = mkdtempSync(join(tmpdir(),"gamma-compare-limits-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const prove = (text,file="changed.gamma") => {
    const name = join(dir,file);
    writeFileSync(name,text);
    const p = sourceFacts(gamma,name);
    assert.equal(p.status,"proved",p.error);
    assert.notEqual(p.requestLimits?.status,"unverified",p.requestLimits?.error);
    return p;
  };
  const compare = (a,b) => inductionChanges(a,b).filter(c => c.kind === "request-limit");
  const original = prove(tiles,"before.gamma");
  const lower = prove(tiles.replace("n - 8","n - 5"));
  const [loss] = compare(original,lower);
  assert.equal(loss.fact.shift,-8);
  assert.equal(loss.replacement.shift,-5);
  assert.equal(loss.basis,"source");
  assert.match(shortRequestLimits(original).join(" "),/Mill.price.size.*multiple of 6/);
  assert.deepEqual(shortRequestLimits({ ...original,status:"contradicted" }),[]);
  assert.match(shortLimitChange(loss),/minus 8 before, minus 5 now/);
  assert.equal(shortLimitChange({ ...loss,subject:"X".repeat(120) }),undefined);
  assert.equal(shortLimitChange({ ...loss,replacement:undefined }),undefined);
  assert.deepEqual(compare(lower,original),[]);
  const file = join(dir,"changed.gamma");
  assert.deepEqual(recheckRequestLimits(gamma,file,lower.digest,[loss]).rows,[]);
  assert.equal(recheckRequestLimits(gamma,file,original.digest,[loss]).status,"unverified");
  const pairs = prove(tiles.replace("/ 6) * 6","/ 12) * 12"));
  assert.deepEqual(compare(original,pairs),[]);
  assert.equal(compare(pairs,original)[0].fact.factor,12);
  const equivalent = prove(tiles.replace("* 6","* (3 + 3)"));
  const target = compare(pairs,original)[0];
  const prior = { ...target,fact:{ op:"multipleOf",factor:6 } };
  assert.deepEqual(recheckRequestLimits(gamma,file,equivalent.digest,[prior]).rows[0].facts,[prior.fact]);
  assert.deepEqual(recheckRequestLimits(gamma,file,equivalent.digest,[target]).rows,[]);
  const direct = prove(tiles.replace("(n / 6) * 6","width"));
  assert.equal(direct.requestLimits.status,"none");
  assert.equal(compare(original,direct).length,2);
  assert.ok(!compare(original,direct).some(c => c.fact.source === "start.width"));
  // The two helper bodies are equal on all valid arguments. Candidate
  // discovery in isolation can nevertheless overlook the old offset.
  const rewritten = prove(tiles.replace("n - 8","n - (3 + 5)"),"same.gamma");
  for (const item of compare(original,rewritten)) assert.equal(item.basis,"source");
  const run = invoke(dir,gamma,["review","before.gamma","same.gamma","--out","report"]);
  assert.equal(run.status,0,run.stdout + run.stderr);
  const report = JSON.parse(readFileSync(join(dir,"report/report.json")));
  assert.equal(report.status,"preserved");
  assert.equal(report.evidence.proof.status,"proved");
  assert.doesNotMatch(brief(report),/minus 8 before/);
  assert.ok(!report.changes.some(c => c.kind === "request-limit"));
  // The retry has to discharge the precise old target. Neither its
  // previous certificate nor a passing caller sample is a premise.
  const again = report.evidence.recheckedRequestLimits;
  if (!again) {
    const target = rewritten.requestLimits.rows.flatMap(r => r.facts).find(f => f.source === "start.limit");
    assert.deepEqual(target,loss.fact);
  } else {
    assert.equal(again.status,"proved",again.error);
    assert.equal(again.digest,rewritten.digest);
    assert.deepEqual(again.rows[0].facts,[loss.fact]);
    for (const proof of [again.history,again.proof]) {
      const p = invoke(dir,"z3",[join("report/current",proof.file)]);
      assert.equal(p.stdout.trim(),"sat\nunsat");
    }
  }
});
