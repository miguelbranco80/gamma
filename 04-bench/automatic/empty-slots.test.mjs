import assert from "node:assert/strict";
import { mkdtempSync,readFileSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { test } from "node:test";
import { choiceLaws,choiceShort } from "../../compiler/bin/model/choice-law.mjs";
import { emptySlots,emptyShort,emptyFull } from "../../compiler/bin/model/empty-slots.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { timerAlignment } from "../../compiler/bin/model/timer-alignment.mjs";
import { replyWindows } from "../../compiler/bin/model/reply-windows.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
function fixture(t,code) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-slots-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"input.gamma");
  writeFileSync(file,code);
  const facts = sourceFacts(gamma,file,dir);
  assert.equal(facts.status,"proved",facts.error);
  return {facts,file};
}

test("two replies fill one slot while induction excludes the other throughout",async t=>{
  const source = readFileSync(resolve(import.meta.dirname,"../auto-holdout/dispatch/dispatch.gamma"),"utf8");
  const {file,facts} = fixture(t,source.replace("hill: Some(q)","pier: Some(q)"));
  const choices = await choiceLaws(gamma,file,facts.digest);
  assert.deepEqual(choiceShort(choices),[]);
  const windows = await replyWindows(gamma,file,await timerAlignment(gamma,file,facts.digest));
  const result = emptySlots(facts,windows,choices);
  assert.equal(result.induction,facts.proof.digest);
  assert.equal(result.rows.length,1);
  const [row] = result.rows;
  assert.equal(row.state,"Collecting");
  assert.equal(row.field,"saved.hill");
  const fact = facts.states.find(s=>s.tag===row.state).facts[row.fact];
  assert.deepEqual(fact,{a:"saved.hill.#isSome",op:"==",b:false});
  assert.deepEqual(row.fills.map(r=>r.event).sort(),["Press.quote.hill::Offered","Press.quote.pier::Offered"]);
  for (const {window,point} of row.fills) {
    const sample = windows.rows[window].sample;
    assert.equal(sample.start.state.value.hill.tag,"None");
    assert.equal(sample.start.state.value.pier.tag,"None");
    assert.equal(sample.points[point].outcome,"filled");
  }
  assert.match(emptyShort(result).join(" "),/hill is always empty in Collecting.*Select cannot see both.*each filled pier/);
  assert.match(emptyFull(result).join("\n"),/separate SQLite runs/);

  const stale = emptySlots(facts,{...windows,program:{digest:"other"}},{...choices,digest:"other"});
  assert.equal(stale.rows[0].fills.length,0);
  assert.equal(stale.rows[0].choices.length,0);
  const altered = structuredClone(windows);
  altered.rows[0].field="saved.hill";
  const conflict = emptySlots(facts,altered,choices);
  assert.equal(conflict.status,"disagreement");
  assert.match(emptyFull(conflict)[0],/contradicts/);
});

test("distinguish permanently empty, maybe filled, nested inactive and unreachable options",t=>{
  const source = `module Reading
version 1
type Log { note: Option<String> }
type Channel { earlier: Option<Log>, next_sample: Option<Int>, storage: Log }
event { Gain { n: Int } }
states v1 { Waiting(Channel) terminal End(Option<Int>) }
machine Reading {
  init() => enter Waiting(Channel { earlier: None, next_sample: None, storage: Log {note: None} })
  state Waiting(s) {
    on Gain(e) => stay Waiting(s with { next_sample: Some(e.n) })
  }
}`;
  const {facts} = fixture(t,source);
  const report = emptySlots(facts);
  assert.deepEqual(report.rows.map(r=>r.field).sort(),["saved.earlier","saved.storage.note"]);
  assert.match(emptyFull(report).join("\n"),/storage.note is always empty/);
  assert.equal(emptySlots({...facts,status:"contradicted"}),undefined);
  assert.equal(emptySlots({...facts,proof:undefined}),undefined);
  const live = fixture(t,source.replace("earlier: None","earlier: Some(Log { note: None })")
    .replace("storage: Log {note: None}",'storage: Log {note: Some("x")}'));
  assert.equal(emptySlots(live.facts),undefined);
});
