// From the repository root with the release compiler and Z3, run
// node 04-bench/automatic/timeout-loop-matrix.mjs [NEW_DIRECTORY].
// No model labels, expected period, source annotations or saved examples.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";
import { checkTimeoutIteration } from "../../compiler/bin/model/iteration.mjs";
import { timeoutLoops } from "../../compiler/bin/model/timeout-loops.mjs";
import { program } from "../../compiler/bin/model/upgrade-store.mjs";
import { corpus } from "./bare.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const root = resolve(process.env.GAMMA_CORPUS ?? join(import.meta.dirname,"../.."));
const ordinary = async file => program(gamma,file,await program(gamma,file));

function source([a,b,c]) {
  return `module Status
version 1
external Api { send readonly read(id: Nat, timeout: Duration) -> Done | TimedOut }
states v1 { Waiting(Nat) terminal Finished }
machine Status uses Api {
  init() => { send Api.read(0, timeout: 7ms) enter Waiting(0) }
  state Waiting(n) {
    on Api.read::Done => enter Finished
    on Api.read::TimedOut => {
      let m = if n == 0 { ${a} } else { if n == 1 { ${b} } else { ${c} } }
      if m == 3 { enter Finished } else { send Api.read(m, timeout: 7ms) stay Waiting(m) }
    }
  }
}`;
}

// Walk each table without constructing a Gamma program. Recover the exact
// values and period independently of the analyzer and SQLite.
function expected(table) {
  const seen = new Set();
  let n = 0;
  while (n !== 3 && !seen.has(n)) { seen.add(n); n = table[n]; }
  if (n === 3) return { kind:"finite",steps:seen.size };
  return { kind:n === table[n] ? "fixed" : "rotation",steps:19,word:[...seen].slice([...seen].indexOf(n)) };
}

async function independent(machine,table,oracle) {
  let clock = 1000, n = 0, calls = 0;
  const db = new SqliteGammaStore({ dbPath:":memory:",bootId:"other",nowMs:()=>clock });
  try {
    const runner = createRunner(machine,db,{ async execSend(c) {
      assert.deepEqual([c.attemptId,c.payload.id,c.timeoutMs],[++calls,n,7]);
      clock += 7;
      return {tag:"TimedOut"};
    } });
    runner.create("job",{});
    for (let i=1; i<=oracle.steps; i++) {
      clock += i; // A different dispatch delay after every decision.
      assert.equal((await runner.pump("job")).intentsDispatched,1);
      n = table[n];
      assert.deepEqual(runner.getState("job").state,n===3 ? {tag:"Finished"} : {tag:"Waiting",value:n});
    }
    assert.equal(n===3,oracle.kind==="finite");
    return calls;
  } finally { db.close(); }
}

async function tables(out) {
  const totals = { finite:0,fixed:0,rotation:0,calls:0 };
  for (let i=0; i<64; i++) {
    const table = [i%4,(i>>2)%4,(i>>4)%4], oracle = expected(table);
    const file = join(out,"table-"+i+".gamma");
    writeFileSync(file,source(table));
    const result = await timeoutLoops(gamma,file);
    assert.equal(result?.status,"analyzed",String(table) + " " + result?.error);
    const [row] = result.rows;
    assert.equal(row.status==="proved",oracle.kind!=="finite",String(table));
    assert.equal(!!row.sample,oracle.kind!=="finite",String(table));
    if (row.proof) {
      const word = [row.proof,...(row.proof.following ?? [])];
      assert.deepEqual(word.map(w=>w.state.value),oracle.word);
      assert.deepEqual(word.map(w=>w.command.payload.id),oracle.word);
      assert.equal(row.sample.period,oracle.word.length);
      const [a,b,c] = row.sample.boundaries;
      assert.equal(a.digest,b.digest);
      assert.equal(a.digest,c.digest);
      assert.equal(c.atMs-a.atMs,14*oracle.word.length);
      assert.equal(c.attemptId-a.attemptId,2*oracle.word.length);
    }
    totals[oracle.kind]++;
    totals.calls += await independent((await ordinary(file)).machine,table,oracle);
  }
  assert.deepEqual(totals,{finite:26,fixed:26,rotation:12,calls:760});
  console.log("Independent tables",totals);
}

async function examples(out) {
  const bare = join(out,"bare");
  const rows = corpus(bare).filter(r=>r.executable);
  assert.equal(rows.length,22);
  for (const [mode,dir] of [["bare",bare],["original",root]]) {
    let proved = 0, programs = 0, assigned = 0;
    for (const row of rows) {
      const file = join(dir,row.file);
      const result = await timeoutLoops(gamma,file);
      if (!result) continue;
      row[mode] = result;
      assert.equal(result.status,"analyzed",file + " " + (result.error ?? result.disagreement?.error));
      const p = await ordinary(file);
      if (mode==="bare") assert.equal(p.info.enforcements,0);
      for (const r of result.rows) {
        assert.equal(r.status,"proved",file + " " + r.operation);
        assert.equal(checkTimeoutIteration(gamma,p,JSON.parse(JSON.stringify(r.proof))),r.line);
        if (p.machine.local?.role==="writer") {
          const init = r.sample.trace.find(step=>step.machine===p.machine.name && step.event==="Init");
          assert.deepEqual(init.args,{ batch:r.proof.context.batch,head:r.proof.queue.head,tail:{ tag:"None" } });
          assert.equal(r.proof.queue.operation,p.machine.local.operation);
          assert.equal(r.sample.trace[0].machine,result.local.task.program);
          assigned++;
        } else assert.equal(r.proof.queue,undefined);
        const [a,b,c] = r.sample.boundaries;
        assert.equal(a.digest,c.digest);
        assert.equal(a.digest,b.digest);
        assert.equal(c.attemptId-a.attemptId,2);
        assert.equal(c.atMs-a.atMs,2*r.proof.command.timeoutMs);
        proved++;
      }
      programs++;
    }
    assert.deepEqual({ programs,proved,assigned },{ programs:13,proved:22,assigned:3 });
    console.log(mode,{ programs,proved,assigned });
  }
  const keys = r => r?.rows.map(c=>[c.from,c.operation,c.status]);
  for (const row of rows) assert.deepEqual(keys(row.bare),keys(row.original),row.file);
  writeFileSync(join(out,"timeout-loops.json"),JSON.stringify(rows,null,2)+"\n");
}

const retain = process.argv[2];
const out = retain ? resolve(retain) : mkdtempSync(join(tmpdir(),"gamma-timeout-"));
if (retain) mkdirSync(out);
try {
  await tables(out);
  await examples(out);
} finally { if (!retain) rmSync(out,{ recursive:true,force:true }); }
