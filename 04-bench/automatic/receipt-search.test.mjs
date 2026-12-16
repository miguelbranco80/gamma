import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { enforcedProgram } from "../../compiler/bin/model/compare-rules.mjs";
import { receiptPaths } from "../../compiler/bin/model/receipt-paths.mjs";
import { invoke } from "./bare.mjs";

const bin = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-unusual-receipt-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test("one reference outside the eight sample values breaks only recovered moves",t=>{
  const dir = scratch(t);
  const app = readFileSync(resolve(import.meta.dirname,"../auto-holdout/supply/app.gamma"),"utf8");
  const found = "on Pool.receipt::Found(proof) => {\n      if valid_receipt(move, proof)";
  writeFileSync(join(dir,"app.gamma"),app.replace(found,found+' && proof.reference != "M-392"'));
  const r = invoke(dir,bin,["review","app.gamma","--out","proof"]);
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(r.stdout,/With reference changed from .* to "M-392".*Done and Investigate/);
  const e = JSON.parse(readFileSync(join(dir,"proof/report.json"))).evidence;
  for (const x of [e.receiptPaths,e.reopenedReceipts]) {
    assert.equal(x.status,"sampled",x.error);
    assert.equal(x.agreement.rows[0].status,"open");
    const first = x.agreement.rows[0].initial, [s] = x.samples;
    assert.equal(first.sameTerminal,true);
    assert.equal(first.difference,undefined);
    assert.equal(x.search.confirmed,1);
    assert.equal(s.suggested.changedClock,false);
    assert.deepEqual(s.suggested.field.path,["reference"]);
    assert.deepEqual(s.start,first.start);
    assert.deepEqual(s.write,first.write);
    const expected = { move:s.write.payload.load,reference:"M-392" };
    assert.deepEqual(s.direct.history.inputs[0].event.payload,expected);
    assert.deepEqual(s.recovered.history.inputs[1].event.payload,expected);
    assert.equal(s.direct.ending.views.v1.phase,"moved");
    assert.equal(s.recovered.ending.views.v1.phase,"review");
  }
});

const source = `module Score
version 1
type Grade { mark: Nat, absence: Bool }
type Card { grade: Grade, record_id: String }
external Store {
  send save(record_id: String, timeout: Duration) -> Ready(Card) | TimedOut | UncertainCrash
  send readonly find(record_id: String, timeout: Duration) -> Saved(Card) | TimedOut
}
states v1 { Sending Reading terminal Show(Nat) terminal Wait }
machine Score(person: String) uses Store {
  init() => { send Store.save(person, timeout: 2s) enter Sending }
  state Sending {
    on Store.save::Ready(c) => enter Show(c.grade.mark)
    on Store.save::{TimedOut | UncertainCrash} => {
      send Store.find(person, timeout: 1s)
      enter Reading
    }
  }
  state Reading {
    on Store.find::Saved(c) => {
      if c.grade.mark == 470003 && c.grade.absence && c.record_id == person {
        enter Show(0)
      } else { enter Show(c.grade.mark) }
    }
    on Store.find::TimedOut => enter Wait
  }
}`;

test("a model assignment still needs two accepted replies and a consistent recorded body",async t=>{
  const file = join(scratch(t),"app.gamma");
  const person = "from-the-start";
  const seeds = { groups:new Map([["x",[[{init:{ person },atMs:21}]]]]),gaps:[] };
  for (const denied of [false,true]) {
    writeFileSync(file,source+(denied ? `
contract {
  enforce offered on Store.find::Saved(k, c) => c.grade.mark != 470003
}
` : ""));
    const p = await enforcedProgram(bin,file);
    for (const loss of ["TimedOut","UncertainCrash"]) {
      const x = await receiptPaths(bin,file,p.info.digest,seeds,undefined,undefined,loss);
      assert.equal(x.status,"sampled",x.error);
      assert.equal(x.search.queries,1);
      assert.equal(x.search.proposals,1);
      const [s] = x.samples;
      if (denied) {
        assert(x.gaps.includes("ContractError"));
        assert.equal(x.search.replays,0);
        assert.equal(s.difference,undefined);
        continue;
      }
      const c = s.direct.history.inputs[0].event.payload;
      assert.deepEqual(c,{grade:{mark:470003,absence:true},recordId:person});
      assert.deepEqual(c,s.recovered.history.inputs[1].event.payload);
      assert.deepEqual(s.recovered.history.records,[{method:"Store.save",payload:{recordId:person}}]);
      assert.equal(s.difference.before,470003);
      assert.equal(s.difference.after,0);
    }
  }
});
