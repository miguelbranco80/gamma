import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile, hash } from "../../compiler/bin/model/load.mjs";
import { sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printRanking } from "../../compiler/bin/model/ranking-text.mjs";
import { crosscheck } from "../../compiler/bin/model/crosscheck.mjs";
import { invoke, stripped } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const payments = "04-bench/exp4-payments/";
const publish = "04-bench/exp5-publish/";
const compact = r => r.absence?.cases.map(c => [c.from, c.operation, c.answers.map(a => a.event.split("::")[1]), c.budget?.upper]);
const render = r => { const lines = []; printRanking(r, line => lines.push(line)); return lines.join("\n"); };

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-absent-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir, "app.gamma");
  const write = (name, value) => writeFileSync(join(dir,name), value);
  function analyze(text, keep = false) {
    writeFileSync(file, text);
    const p = sourceFacts(gamma,file,keep ? dir : undefined);
    assert.equal(p.status,"proved",p.error);
    const r = p.ranking;
    assert.notEqual(r.status,"unverified",r.error);
    if (r.absence) assert.equal(r.proof.requires,p.proof.digest);
    return r;
  }
  return { dir, file, write, analyze };
}

function solve(input) {
  const r = spawnSync("z3", ["-in","-smt2"], { input, encoding:"utf8" });
  assert.equal(r.status,0,r.stderr + r.stdout);
  return r.stdout.trim();
}

test("the only response tag can hide an unbounded mismatch, even with ordinary service", t => {
  const { dir, write, analyze } = setup(t);
  write("protocol.gamma", stripped(payments + "protocol.gamma"));
  const writer = stripped(payments + "writer.gamma");
  const r = analyze(writer,true);
  assert.equal(r.status,"open");
  assert.equal(r.absence.level,"rank");
  assert.deepEqual(compact(r), [["Watching","Storage.watch",["Confirmed"],2]]);
  const [{ answers, budget }] = r.absence.cases;
  assert.equal(budget.field, "saved.tail.#isSome");
  assert.deepEqual(answers[0].when, [
    { a:"input.operation", op:"==", b:"saved.head.payment.operation" },
    { a:"input.posting", op:"==", b:"saved.head.posting" },
  ]);
  assert.match(render(r),/At most two are Confirmed.*input.operation.*input.posting/);
  const script = readFileSync(join(dir,r.proof.file),"utf8");
  assert.equal(hash(script),r.proof.digest);
  assert.equal(solve(script),"unsat");
  // Two separate checks. Either omit the tag descent in the graph, or
  // require at most one matching confirmation even with two items.
  assert.equal(solve(script.replace(/^\(define-fun rank .*$/m,"(define-fun rank () Bool control)")),"sat");
  const short = script.replace(/(; at most 2 counted answers[^\n]*\n[^\n]+)/,
    s => s.replaceAll(" 2 1)", " 1 1)"));
  assert.equal(solve(short),"sat");
  assert.equal(analyze(hidden(writer)).absence,undefined);
});

const hidden = source => source.replace("if matches(s.head, receipt)",
  'if matches(s.head, receipt) && receipt.entry == "accepted"');

test("two real queued callers attain the bound. One extra condition breaks it", async t => {
  for (const mutate of [false,true]) {
    const { dir, file, write, analyze } = setup(t);
    write("protocol.gamma",stripped(payments + "protocol.gamma"));
    write("payout.gamma",stripped(payments + "payout.gamma"));
    const source = stripped(payments + "writer.gamma");
    const proof = analyze(mutate ? hidden(source) : source);
    const { bindings:{ payoutMachine,createPayout } } = await compile(gamma,join(dir,"payout.gamma"));
    const { bindings:{ writerMachine,createWriter } } = await compile(gamma,file);
    const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"two" });
    const queue = db.linkWriter(payoutMachine,writerMachine,(item,answer) =>
      item.payment.operation === answer.operation && item.posting === answer.posting);
    const watched = new Map();
    let matched = 0;
    const externals = {
      Approvals:{ check:() => ({ tag:"Granted", value:"permit" }) },
      Bank:{ post:({ order }) => ({ tag:"Posted", value:"post-" + order.operation }) },
      Storage:{
        write:() => ({ tag:"Submitted" }),
        watch:({ item }) => {
          const id = item.payment.operation, seen = watched.get(id) ?? 0;
          watched.set(id,seen+1);
          const value = { operation:seen === 0 ? "other" : id,
            posting:seen === 1 ? "other" : item.posting, entry:seen < 4 ? "early" : "accepted" };
          if (value.operation === id && value.posting === item.posting) matched++;
          return { tag:"Confirmed", value };
        },
      },
    };
    const payout = createPayout({ db,externals }), writer = createWriter({ db,externals });
    t.after(async () => { await Promise.all([payout.close(),writer.close()]); db.close(); });
    for (const operation of ["first","second"]) {
      payout.create(operation,{ operation, payee:"Jo", currency:"CHF", gross:500 });
      await payout.runner.pump(operation);
      await payout.runner.pump(operation);
      assert.equal(payout.get(operation).state.tag,"Recording");
    }
    const batch = queue.flush();
    for (let i=0; i<16 && writer.get(batch).state.tag !== "Complete"; i++) await writer.runner.pump(batch);
    assert.equal(writer.get(batch).state.tag,"Complete");
    assert.equal(watched.size,2);
    assert.equal(matched,mutate ? 6 : 2);
    if (mutate) assert.equal(proof.absence,undefined);
    else assert.equal(proof.absence.cases[0].budget.upper,matched);
    for (const id of watched.keys()) assert.equal(payout.get(id).state.value.tag,"Paid");
  }
});

test("a lookup loop after ordinary answers and an indexer with three independent failure routes", t => {
  const { write, analyze } = setup(t);
  write("protocol.gamma",stripped(payments + "protocol.gamma"));
  const payout = stripped(payments + "payout.gamma");
  const r = analyze(payout);
  assert.equal(r.absence.level,"control");
  assert.deepEqual(compact(r),[
    ["Authorizing","Approvals.check",["Granted","Denied"],1],
    ["Looking","Bank.lookup",["Found"],1],
  ]);
  assert.equal(analyze(payout.replace("Found(id) => resume id","Found(id) => retry")).absence,undefined);
  write("protocol.gamma",stripped(publish + "protocol.gamma"));
  const indexer = stripped(publish + "indexer.gamma");
  const index = analyze(indexer);
  assert.deepEqual(compact(index),[
    ["Reading","Repository.current",["Head"],undefined],
    ["Applying","Repository.apply",["Stored"],undefined],
    ["Looking","Repository.find",["Known"],2],
  ]);
  assert.equal(analyze(indexer.replace("tail: None","tail: Some(next)")).absence,undefined);
});

test("two separate occurrences of the same operation need different sets of replies", t => {
  const { analyze } = setup(t);
  const print = analyze(stripped("04-bench/exp6-first-use/print/main.gamma"));
  assert.deepEqual(compact(print),[
    ["Checking","Spool.inspect",["Empty","Found","Unreadable"],1],
    ["Reconciling","Spool.inspect",["Found","Unreadable"],1],
  ]);
  const files = stripped("04-bench/exp6-first-use/files/main.gamma");
  assert.deepEqual(compact(analyze(files)),[
    ["Checking","Vault.inspect",["Vacant","Occupied"],1],
    ["Reconciling","Vault.lookup",["Found","Different"],1],
  ]);
  const retry = files.replace("Found(result) => { enter Archived(sha256) }",
    "Found(result) => { send Vault.lookup(id, sha256, timeout: 5s) stay Reconciling(current) }");
  assert.deepEqual(compact(analyze(retry))[1],["Reconciling","Vault.lookup",["Different"],1]);
});

test("a single saved flag can stop a repeating alarm without a service premise", t => {
  const { analyze } = setup(t);
  const tick = `module Tick
version 1
states v1 { Waiting(Bool) terminal Done }
machine Tick {
  init() => enter Waiting(true)
  state Waiting(pending) after 1ms => Wake {
    on Wake => if pending { enter Waiting(false) } else { enter Done }
  }
}`;
  const r = analyze(tick);
  assert.equal(r.sufficient,"rank");
  assert.equal(r.measures[0].bit,true);
  assert.match(render(r),/changes from true to false/);
  const reset = analyze(tick.replace("Waiting(false)","Waiting(true)"));
  assert.equal(reset.status,"open");
  assert.equal(reset.absence,undefined);
});

test("counting repeated losses consumes request credit. Retrying every answer defeats it", t => {
  const { analyze } = setup(t);
  const source = `module Gate
version 1
external Meter { send readonly read(timeout: Duration) -> Result | TimedOut }
event { Stop }
states v1 { Active terminal Done }
machine Gate uses Meter {
  init() => { send Meter.read(timeout: 1s) enter Active }
  state Active {
    on Meter.read::TimedOut => { send Meter.read(timeout: 1s) stay Active }
    on Meter.read::Result => stay Active
    on Stop => enter Done
  }
}`;
  const r = analyze(source);
  assert.equal(r.sufficient,"service");
  assert.equal(r.absence.level,"protocol");
  assert.deepEqual(r.absence.cases[0].budget,{ upper:1, active:[], replyCredit:true });
  const again = analyze(source.replace("Result => stay Active","Result => { send Meter.read(timeout: 1s) stay Active }"));
  assert.equal(again.status,"open");
  assert.equal(again.absence,undefined);
});

test("the executable audit rejects a lowered count bound and either missing equality", async t => {
  const { dir, file, write } = setup(t);
  write("protocol.gamma",stripped(payments + "protocol.gamma"));
  write("app.gamma",stripped(payments + "writer.gamma"));
  const proof = sourceFacts(gamma,file);
  const run = invoke(dir,gamma,["verify",file,"--automatic","--out","archive"]);
  assert.equal(run.status,0,run.stdout + run.stderr);
  const check = p => crosscheck(gamma,file,join(dir,"archive"),undefined,p);
  const good = await check(proof);
  assert.equal(good.status,"sampled");
  assert.ok(good.explored.induction.ranking.budgets > 0);
  assert.ok(good.explored.induction.ranking.matched > 0);
  for (const edit of [
    c => { c.budget.upper = 1; },
    c => c.answers[0].when.pop(),
    c => c.answers[0].when.shift(),
  ]) {
    const changed = structuredClone(proof);
    edit(changed.ranking.absence.cases[0]);
    const bad = await check(changed);
    assert.equal(bad.disagreement?.check,"ranking");
  }
});
