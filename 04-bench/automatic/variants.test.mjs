// Match tags, bindings and values should line up in the proof, generated
// decisions and the actual SQLite store. Neither absent nor wrong-tag
// payloads can witness an arithmetic failure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { sourceFacts, inductionPlan } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";
import { expressionReplay } from "../../compiler/bin/model/expression-replay.mjs";
import { sourcePair } from "../../compiler/bin/model/source-pair.mjs";
import { inspectFact } from "../../compiler/bin/model/invariant-samples.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { variants } from "../auto-holdout/measure/variants.mjs";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const render = proof => {
  const out = [];
  printInduction(proof, str => out.push(str));
  return out.join("\n");
};

function setup(t, src) {
  const dir = mkdtempSync(join(tmpdir(),"gamma-variants-"));
  t.after(() => rmSync(dir,{ recursive:true,force:true }));
  const file = join(dir,"app.gamma");
  writeFileSync(file,src);
  const proof = sourceFacts(gamma,file,dir);
  assert.equal(proof.status,"proved",proof.error);
  assert.equal(proof.evaluation.status,"analyzed",proof.evaluation.error);
  return { dir,file,proof,replay:() => expressionReplay(gamma,file,proof) };
}

test("exact stock changes the actual slip and the optional constructor is a prerequisite", async t => {
  const old = setup(t,variants[0].source), next = setup(t,variants.find(v => v.id === "require-spare").source);
  const report = invoke(old.dir,gamma,["review",old.file,next.file,"--json"]);
  const { evidence:e,status } = JSON.parse(report.stdout);
  assert.equal(status,"changed");
  const { before,after,path,inputs } = e.sourceReplay.change;
  assert.deepEqual([before,after,path],["ready","short","views.v1.status"]);
  const [{init},{event}] = inputs;
  const { pages,copies,duplex,job,press } = init;
  const count = Math.ceil((duplex ? Math.ceil(pages/2) : pages) * copies / 500);
  assert.ok(count > 0);
  assert.deepEqual(event,{kind:"Stock",payload:{job,press,available:{tag:"Some",value:count}}});
  for (const [i,v] of [old,next].entries()) {
    const { bindings:{ createPrintDesk,printDeskViews } } = await compile(gamma,v.file);
    const client = createPrintDesk({db:":memory:",nowMs:() => 12345,externals:{}});
    try {
      for (const [id,available] of [["exact",count],["spare",count+1]]) {
        client.create(id,init);
        client.stock(id,{job,press,available:{tag:"Some",value:available}});
        const short = i === 1 && id === "exact";
        assert.deepEqual(printDeskViews.v1(client.get(id).state),short ?
          {status:"short",reams:0} : {status:"ready",reams:count});
      }
    } finally { await client.close(); }
    assert.match(render(v.proof),/Stock.available is Some/);
    assert.doesNotMatch(render(v.proof),/#isSome/);
    for (const target of ["Short","Ready"]) {
      const row = v.proof.prerequisites.find(r => r.target === target);
      assert.ok(row.facts.some(f => f.a === "input.available.#isSome" && f.b === true));
    }
  }
});

const survey = `module Survey
version 1
type Quantity = Int where self >= 0 && self < 10000
type Reading { row_id: String, stock: Quantity }
event { Record(Result<Option<Reading>, Int>) }
states v1 { Open terminal Accepted(Int) terminal Bad(Int) terminal Wait }
machine Survey(row_id: String, target: Quantity) {
  init() => enter Open
  state Open {
    on Record(raw) => {
      let data = raw
      match data {
        Err(code) => {
          if code == -3 { enter Bad(17) } else { enter Wait }
        }
        Ok(data) => {
          match data {
            None => enter Wait
            Some(r) => {
              if r.row_id == row_id && r.stock == target && target > 2912 {
                enter Accepted(r.stock)
              } else { enter Wait }
            }
          }
        }
      }
    }
  }
}`;

test("a Result and an Option retain distinct payloads under a shadowing match", async t => {
  const a = setup(t,survey);
  const { prerequisites:rules } = a.proof;
  const accepted = rules.find(r => r.target === "Accepted").facts;
  assert.ok(accepted.some(f => f.a === "input.#isOk" && f.b === true));
  assert.ok(accepted.some(f => f.a === "input.#Ok.#isSome" && f.b === true));
  const stock = accepted.find(f => [f.a,f.b].includes("input.#Ok.#Some.stock") &&
    [f.a,f.b].includes("start.target") && f.op === "==");
  assert.ok(stock);
  const bad = rules.find(r => r.target === "Bad").facts;
  assert.ok(bad.some(f => f.a === "input.#isOk" && f.b === false));
  assert.ok(!bad.some(f => f.a.includes(".#Ok.")));
  assert.ok(!rules.some(r => r.target === "Wait"));
  const input = { tag:"Ok",value:{tag:"Some",value:{rowId:"x",stock:3271}} };
  for (const wrong of [{tag:"Err",value:input.value},{tag:"Ok",value:{tag:"None"}}]) {
    assert.ok(inspectFact({start:{target:3271},input:wrong},stock));
  }
  assert.equal(inspectFact({start:{target:3271},input},stock),undefined);
  const b = setup(t,survey.replace("Accepted(r.stock)","Accepted(r.stock + 1)"));
  const result = await sourcePair(gamma,[a.file,b.file],{ proof:{status:"unverified"},compatibility:{status:"compatible"},
    currentInduction:b.proof,previousInduction:a.proof });
  assert.equal(result.status,"changed",JSON.stringify(result));
  const [{init},{event}] = result.change.inputs;
  assert.ok(init.target > 2912);
  assert.deepEqual(event.payload,{tag:"Ok",value:{tag:"Some",value:{rowId:init.rowId,stock:init.target}}});
  assert.deepEqual([result.change.before,result.change.after],[init.target,init.target+1]);
  const negative = await setup(t,survey.replace("Bad(17)","Bad(1 / (code + 3))")).replay();
  assert.deepEqual(negative.firstFailure.trace[1].event.payload,{tag:"Err",value:-3});
});

const select = `module Pick
version 1
type Impossible = Int where self > 4 && self <= 3
event { Select(Option<Impossible>) }
states v1 { Waiting terminal Done(Int) }
machine Pick {
  init() => enter Waiting
  state Waiting {
    on Select(choice) => {
      match choice {
        None => enter Done(8 / 0)
        Some(n) => enter Done(7 / n)
      }
    }
  }
}`;

test("even an uninhabited payload cannot exclude None, including after constructor changes", async t => {
  const c = setup(t,select);
  const f = (await c.replay()).firstFailure;
  assert.deepEqual(f.trace[1].event,{kind:"Select",payload:{tag:"None"}});
  const safe = setup(t,select.replace("8 / 0","8"));
  assert.equal(await safe.replay(),undefined);
  assert.equal(safe.proof.evaluation.counts.excluded,1);
  // The type's condition cannot be lifted to None by the alternate arm.
  const alt = setup(t,select.replaceAll("Option<Impossible>","Result<Impossible, Int>")
    .replace("Some(n)","Ok(n)").replace("None => enter Done(8 / 0)","Err(e) => enter Done(8 / (e - 7821))"));
  assert.deepEqual((await alt.replay()).firstFailure.trace[1].event.payload,{tag:"Err",value:7821});
});

test("prove the saved tag on every incoming path and challenge it against the real machine", async t => {
  const source = `module Shelf
version 1
event { Count }
states v1 { ShelfState(Option<Int>) terminal Hit(Int) terminal Miss }
machine Shelf(n: Int) {
  init() => enter ShelfState(Some(n))
  state ShelfState(stored) {
    on Count => {
      match stored {
        Some(n) => enter Hit(n)
        None => enter Miss
      }
    }
  }
}`;
  const { dir,file,proof } = setup(t,source);
  const state = (p,name) => p.states.find(s => s.tag === name);
  const present = state(proof,"ShelfState").facts.find(f => f.a === "saved.#isSome");
  assert.equal(present.b,true);
  assert.equal(state(proof,"Miss").excluded,true);
  const {proof:next} = setup(t,source.replace("Some(n))","None)"));
  assert.equal(state(next,"Hit").excluded,true);
  const {proof:both} = setup(t,source.replace("Some(n))","if n == 0 { None } else { Some(n) })"));
  assert.ok(!state(both,"Hit").excluded && !state(both,"Miss").excluded);
  const out = join(dir,"model");
  assert.equal(invoke(dir,gamma,["verify",file,"--automatic","--out",out]).status,0);
  const good = await crosscheck(gamma,file,out,undefined,proof);
  assert.equal(good.status,"sampled",JSON.stringify(good.disagreement));
  present.b = false;
  const wrong = await crosscheck(gamma,file,out,undefined,proof);
  assert.equal(wrong.status,"disagreement");
  assert.equal(wrong.disagreement.check,"induction");
});

test("a borrowed payload is in scope only in the selected block", async t => {
  const source = `module Probe
version 1
external Meter { send readonly ping(n: Int, timeout: Duration) -> Answer | TimedOut }
event { Send(Option<Int>) }
states v1 { Idle Waiting terminal Done }
machine Probe(n: Int) uses Meter {
  init() => enter Idle
  state Idle {
    on Send(p) => {
      if let Some(n) = p { send Meter.ping(10 / (n - 9825), timeout: 1s) }
      enter Waiting
    }
  }
  state Waiting {
    ignore Send
    on Meter.ping::{Answer | TimedOut} => enter Done
  }
}`;
  const c = setup(t,source);
  const r = await c.replay();
  assert.deepEqual(r.firstFailure.trace[1].event.payload,{tag:"Some",value:9825});
  assert.match(render(c.proof),/Send is Some/);
  const h = inductionPlan(gamma,c.file).handlers.find(h => h.event === "Send");
  assert.ok(h.routes[0].sends[0].when.includes(h.vars["input.#isSome"]));
  const { bindings:{ probeMachine:m } } = await compile(gamma,c.file);
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"independent",nowMs:() => 0 });
  try {
    db.createInstance(m,"missing",{n:9825});
    db.dispatchEvent(m,"missing",{kind:"Send",payload:{tag:"None"}});
    assert.deepEqual(db.claimPendingOutbox("missing",0),[]);
  } finally { db.close(); }
});

test("a preference for small inputs cannot conceal a failure at the maximum integer", async t => {
  const source = select.replace("Option<Impossible>","Option<Int>")
    .replace("8 / 0","8").replace("7 / n","n + 1");
  const f = (await setup(t,source).replay()).firstFailure;
  assert.deepEqual(f.trace[1].event.payload,{tag:"Some",value:Number.MAX_SAFE_INTEGER});
});
