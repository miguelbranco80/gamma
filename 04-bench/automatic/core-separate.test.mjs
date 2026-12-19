import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { structural,prepare,certify } from "../../compiler/bin/core/analysis.mjs";
import { finite } from "../../compiler/bin/core/finite.mjs";
import { separate } from "../../compiler/bin/core/separate.mjs";
import { gamma,fixture } from "./choice-cases.mjs";

async function check(file) {
  const u = structural(gamma,file);
  prepare(u);
  certify(u);
  return {u,...await finite(u)};
}

test("losing data correlations can justify a split, a failed search cannot",async t=>{
  const {file} = fixture(t,`module Gate
version 1
event { Next }
states v1 { Waiting(Bool) terminal Done }
machine Gate() {
  init() => enter Waiting(false)
  state Waiting(flag) {
    on Next => if flag { enter Done } else { stay Waiting(true) }
  }
}`);
  const {u,table} = await check(file);
  const row = (origin,destination)=>1+table.moves.findIndex(m=>m.origin === origin && m.destination === destination);
  const start = row(null,"Waiting"), again = row("Waiting","Waiting"), last = row("Waiting","Done");
  assert.ok([start,again,last].every(n=>n>0));
  const invalid = separate(u,table,[start,again,again]);
  assert.ok(invalid.proof.expected.every(a=>a === "unsat"));
  assert.equal(invalid.splits.length,1);
  const ok = separate(u,table,[start,again,last]);
  assert.equal(ok.search.answer,"unsat");
  assert.ok(!ok.proof && !ok.splits);
  assert.match(separate(u,table,[start,last,again]).reason,/Disconnected/);
});

test("text functions can be forgotten during discovery without removing a possible cancellation",async()=>{
  const file = join(import.meta.dirname,"../exp2-payout/payout.gamma");
  const {u,table} = await check(file);
  const first = table.moves.findIndex(m=>!m.from);
  const next = table.moves.findIndex(m=>m.from === table.moves[first].to &&
    m.event === "Checks.run_budget::Fail" && m.destination === "Draining");
  assert.ok(next>=0);
  const answer = separate(u,table,[first+1,next+1]);
  assert.equal(answer.search.answer,"unsat",answer.reason);
  assert.ok(!answer.splits);
});
