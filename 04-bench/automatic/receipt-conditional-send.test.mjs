// Two send sites, one lookup. A proof that counts sites instead of
// enabled requests misses the branch where the terminal amount changes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { program } from "../../compiler/bin/model/compare.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { checkEquation } from "../../compiler/bin/model/receipt-equation.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const source = `module Receipt
version 1
external Mill {
  send post(key: String, timeout: Duration) -> Accepted(Nat) | TimedOut | UncertainCrash
  send readonly find(key: String, timeout: Duration) -> Found(Nat) | TimedOut
}
states v1 { Running Looking(Nat) terminal Finished(Nat) terminal Abandoned }
machine Receipt(key: String, retry: Bool, note: Option<String>) uses Mill {
  init() => { send Mill.post(key, timeout: 1s) enter Running }
  state Running {
    on Mill.post::Accepted(answer) => enter Finished(answer)
    on Mill.post::{TimedOut | UncertainCrash} => {
      if retry {
        if let Some(extra) = note { send Mill.find(extra, timeout: 1s) }
        else { send Mill.find(key, timeout: 1s) }
        enter Looking(1)
      } else {
        send Mill.find(key, timeout: 1s)
        enter Looking(0)
      }
    }
  }
  state Looking(delta) {
    on Mill.find::Found(answer) => enter Finished(answer + delta)
    on Mill.find::TimedOut => enter Abandoned
  }
}`;

function finish(machine, args, lose) {
  let clock = 0;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"receipt",nowMs:() => clock });
  try {
    const id = "A";
    db.createInstance(machine,id,args);
    const claim = expected => {
      const requests = db.claimPendingOutbox(id,clock,machine.protocol.command);
      assert.deepEqual(requests.map(r => r.kind),[expected]);
      const { kind,payload,attemptId,claimGen } = requests[0];
      assert.deepEqual(payload,{ key:id });
      return (tag,value) => db.dispatchEvent(machine,id,{ kind:kind+"::"+tag,attemptId,claimGen,
        ...(value === undefined ? {} : { payload:value }) }).state;
    };
    const post = claim("Mill.post");
    if (!lose) return post("Accepted",9);
    clock = 1000;
    assert.equal(post("TimedOut").tag,"Looking");
    return claim("Mill.find")("Found",9);
  } finally { db.close(); }
}

test("a conditional lookup cannot hide a different receipt on the only active read", async t => {
  const dir = mkdtempSync(join(tmpdir(),"gamma-conditional-receipt-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,"app.gamma");
  for (const changed of [false,true]) {
    writeFileSync(file,changed ? source : source.replace("Looking(1)","Looking(0)"));
    const { bindings:{ receiptMachine:m } } = await compile(gamma,file);
    for (const retry of [false,true]) for (const note of [{ tag:"None" },{ tag:"Some",value:"A" }]) {
      const args = { key:"A",retry,note };
      assert.deepEqual(finish(m,args,false),{ tag:"Finished",value:9 });
      assert.deepEqual(finish(m,args,true),{ tag:"Finished",value:changed && retry ? 10 : 9 });
    }
    const p = await program(gamma,file,false);
    const plan = inductionPlan(gamma,file,p.info.digest);
    for (const tag of ["TimedOut","UncertainCrash"]) {
      const q = { from:"Running",checking:"Looking",direct:"Mill.post::Accepted",
        loss:"Mill.post::"+tag,recovered:"Mill.find::Found" };
      const result = checkEquation(p,plan,q);
      assert.equal(result.status,changed ? "open" : "proved");
    }
  }
});
