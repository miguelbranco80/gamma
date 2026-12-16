// Run with node 04-bench/automatic/timer-path-matrix.mjs [NEW_DIRECTORY].
// Each program has its own two-state clock. Supply the same six hand-written
// schedules at eight times, independently of the examples the analyzer finds.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { timerPaths } from "../../compiler/bin/model/timer-paths.mjs";
import { createRunner, SqliteGammaStore } from "../../runtime/src/index.ts";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const times = [0,1,4,7,8,9,10,11];
const paths = ["early","ordinary","extend","alarm","extend+alarm","cycles"];

function* cases() {
  for (const margin of [1,3]) for (const label of ["Elapsed","Other"])
    for (const release of ["ignore","defer"]) for (const refill of [false,true])
      for (const refresh of [false,true]) yield { margin,label,release,refill,refresh };
}

function source({ margin,label,release,refill,refresh }) {
  const guard = margin === 1 ? "now < end" : "now <= end - 3ms";
  const arm = "if " + guard + " { enter Waiting(end) } else { enter Done }";
  return `module Mixed
version 1
event { Again Leave Add }
states v1 { Waiting(Instant) Side(Instant) terminal Done }
machine Mixed() {
  init() => enter Waiting(now + 10ms)
  state Waiting(end) after 10ms => Elapsed {
    ${release} Again
    ignore Add
    on Leave => enter Side(end)
    on Elapsed => enter Done
  }
  state Side(end) after 2ms => ${label} {
    ignore Leave
    on Add => stay Side(${refill ? "now + 30ms" : "end"})
    on Again => ${arm}
    on ${label} => ${refresh ? "enter Waiting(now + 10ms)" : arm}
  }
}
`;
}

// An overdue alarm may be cancelled by a caller before the next pump.
// A timer of the same name in Side is a different generation.
async function trial(machine,at,path) {
  let now = 0;
  const store = new SqliteGammaStore({ dbPath:":memory:",bootId:"independent",nowMs:() => now });
  try {
    const runner = createRunner(machine,store,{});
    const send = kind => assert.ok(runner.dispatch("a",{ kind }).accepted);
    const state = () => runner.getState("a").state.tag;
    async function fire() {
      now += 2;
      assert.equal((await runner.pump("a")).timersFired,1);
    }
    runner.create("a",{});
    if (path === "early") send("Again");
    now = at;
    if (path === "cycles") {
      for (let i = 0; i < 8 && state() === "Waiting"; i++) {
        send("Leave");
        await fire();
      }
    } else {
      send("Leave");
      if (path.startsWith("extend")) send("Add");
      if (path.endsWith("alarm")) await fire();
      else if (state() === "Side") send("Again");
    }
    const timers = store.findDueTimers("a",Number.MAX_SAFE_INTEGER);
    if (state() === "Done") { assert.deepEqual(timers,[]); return null; }
    assert.equal(state(),"Waiting");
    assert.equal(timers.length,1);
    assert.equal(timers[0].name,"Elapsed");
    assert.ok(timers[0].timerId > 1);
    assert.equal(timers[0].dueAtMs,now+10);
    return timers[0].dueAtMs;
  } finally { store.close(); }
}

async function matrix(dir) {
  const stats = { programs:0,bounded:0,open:0,samples:0,stores:0,active:0,exceeded:0 };
  const records = [];
  for (const variant of cases()) {
    const file = String(stats.programs) + ".gamma";
    const entry = join(dir,file);
    writeFileSync(entry,source(variant),{ flag:"wx" });
    const { bindings,digest } = await compile(gamma,entry);
    // With no source of new time, every return uses the original
    // 10 ms date less its margin. The relative delay adds 10 ms.
    const limit = 20 - variant.margin;
    const fixed = !variant.refill && !variant.refresh;
    const schedules = [];
    let latest = 0;
    for (const at of times) for (const path of paths) {
      const due = await trial(bindings.mixedMachine,at,path);
      stats.stores++;
      schedules.push({ at,path,due });
      if (due === null) continue;
      stats.active++;
      latest = Math.max(latest,due);
      if (fixed) assert.ok(due <= limit,file);
    }
    if (fixed) assert.equal(latest,limit,file);
    else { assert.ok(latest > limit,file); stats.exceeded++; }

    const r = await timerPaths(gamma,entry,digest);
    assert.equal(r.status,"analyzed",r.error);
    const row = r.timers.find(t => t.state === "Waiting");
    assert.equal(row.status,fixed ? "bounded" : "open",file);
    if (fixed) assert.equal(row.cutoff.marginMs,variant.margin,file);
    assert.ok(row.sample,file);
    stats[row.status]++;
    stats.samples++;
    stats.programs++;
    records.push({ file,...variant,limit,latest,status:row.status,sample:row.sample.replacement.dueAtMs,schedules });
  }
  assert.deepEqual(stats,{ programs:32,bounded:8,open:24,samples:32,stores:1536,active:1060,exceeded:24 });
  writeFileSync(join(dir,"matrix.json"),JSON.stringify({ stats,records },null,2) + "\n",{ flag:"wx" });
  console.log(JSON.stringify(stats));
}

assert.ok(process.argv.length <= 3,"Expected at most one new output directory");
const out = process.argv[2];
const dir = out ? resolve(out) : mkdtempSync(join(tmpdir(),"gamma-timer-matrix-"));
if (out) mkdirSync(dir);
try { await matrix(dir); }
finally { if (!out) rmSync(dir,{ recursive:true,force:true }); }
