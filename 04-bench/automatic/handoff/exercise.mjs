import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join,resolve } from "node:path";
import assert from "node:assert/strict";
import { open, id } from "./service.mjs";
import { build } from "./compile.mjs";

assert.equal(process.argv.length,3,"usage: node exercise.mjs NEW_DIRECTORY");
const folder=resolve(process.argv[2]);
mkdirSync(folder);
const facts = await build(folder);
const summary = [];
const times = [0,4,8,12,16,20,24,28];
const first = [0,4,8];
const nth = n => Array.from({length:n},(_,i)=>i*4);
const repeat = (t,n)=>Array(n).fill(t);

async function run(name, {variant="ticket", mode="loss", start=0, pumps=times, crash, queues=times, calls=first, holds=calls, expires, allowPending=false}) {
  const dir = join(folder,name + "-db");
  const program = join(folder,variant);
  mkdirSync(dir);
  if (crash) {
    const child = spawnSync(process.execPath, [join(import.meta.dirname,"service.mjs"),dir,program,crash], {encoding:"utf8",timeout:20000});
    assert.equal(child.status,71,child.error?.message || child.stderr);
  }
  const app = await open(dir,program,mode,start,!!crash);
  try {
    const steps = [];
    if (crash) assert.equal(app.snapshot().rows[0].status,"Dispatched");
    for (const now of pumps) {
      assert.ok(now >= app.clock.now, name);
      app.clock.now = now;
      steps.push(await app.client.runner.pump(id));
    }
    if (mode === "late") {
      assert.equal(app.snapshot().records.length,0);
      app.clock.now=40;
      app.flush();
    }
    const obs = app.snapshot();
    const {rows,transitions,reads,handoffs,records} = obs;
    const expired = transitions.filter(t=>t.event.endsWith("::Expired")).map(t=>t.at);
    const uncertain = transitions.filter(t=>t.event.endsWith("::UncertainCrash")).map(t=>t.at);
    const ids = handoffs.map(x=>x.attempt);
    assert.deepEqual(obs.queues,queues,name + " queue clock");
    assert.deepEqual(handoffs.map(x=>x.at),calls,name + " handoff clock");
    assert.deepEqual(records.map(x=>x.at),holds,name + " provider clock");
    assert.deepEqual(uncertain,crash ? [pumps[0]] : [],name + " crash");
    assert.equal(steps.reduce((n,x)=>n+x.abandonedRecovered,0),Number(!!crash));
    assert.equal(steps.reduce((n,x)=>n+x.intentsExpired,0),expired.length);
    assert.equal(steps.reduce((n,x)=>n+x.intentsDispatched,0),calls.length-Number(crash==="holdCrash"));
    if (expires) assert.deepEqual(expired,expires,name + " expiry clock");
    if (mode === "stall") assert.deepEqual(transitions.filter(t=>t.event.endsWith("::TimedOut")).map(t=>t.at),[3,10]);
    assert.equal(new Set(ids).size,ids.length,name + " repeated ID");
    assert.equal(rows.filter(r=>r.status==="Pending").length, Number(allowPending));
    rows.forEach((r,i)=>{
      const pending = allowPending && i===rows.length-1;
      assert.equal(r.status,pending ? "Pending":"Settled");
      assert.equal(r.gen,pending ? 0:1);
    });
    const fact = facts[variant];
    const dates = rows.map(x=>x.cutoff);
    if (fact.window==="proved") assert.deepEqual(dates,repeat(queues[0]+fact.firstOffset,queues.length));
    if (fact.spacing) assert.ok(queues.every((q,i)=>!i || q-queues[i-1]>=fact.spacing));
    if (fact.queueLimit) assert.ok(queues.length<=fact.queueLimit);
    const monotone = reads.every((v,i)=>!i || v>=reads[i-1]);
    assert.equal(monotone, mode!=="skew");
    if (monotone) {
      for(const call of handoffs) {
        const i = call.attempt-1;
        assert.equal(call.cutoff,dates[i]);
        assert.ok(queues[i]<=call.at && call.at < dates[i]);
      }
      if (fact.window==="proved" && fact.spacing) {
        // Count eligible offsets independently, without dividing D by S.
        let slots=0;
        for (let t=0;t<fact.firstOffset;t+=fact.spacing) slots++;
        assert.equal(fact.eligible,slots,name);
        assert.ok(ids.length<=slots,name);
        assert.ok(ids.every(n=>n<=slots),name);
      }
    } else {
      assert.ok(transitions.every((x,i)=>!i || x.at>=transitions[i-1].at));
      assert.ok(ids.length>3);
    }
    writeFileSync(join(dir,"trace.json"),JSON.stringify({name,mode,variant,crash,steps,...obs},null,2));
    summary.push({name,queues:queues.length,handoffs:calls.length,ids:ids.join(","),expired:expired.length,holds:holds.length});
  } finally { await app.close(); }
}

await run("late-queues",{expires:[12,16,20,24,28]});
await run("delayed-start",{pumps:[12,16,20,24],queues:[0,16,20,24],calls:[],expires:[12,16,20,24]});
await run("last-millisecond",{pumps:[11,15,19],queues:[0,15,19],calls:[11],expires:[15,19]});
await run("claim-before-gate-at-cutoff",{pumps:[11,16],queues:[0,16],mode:"tie",calls:[],expires:[12,16]});
await run("full-timeouts",{mode:"stall",pumps:[0,6,7,13,14,18,22],queues:[0,7,14,18,22],calls:[0,7],holds:[],expires:[14,18,22]});
await run("interrupted-before-handoff",{crash:"claimCrash",calls:[4,8],expires:[12,16,20,24,28]});
await run("interrupted-after-hold",{crash:"holdCrash",expires:[12,16,20,24,28]});
await run("reopen-after-cutoff",{crash:"holdCrash",pumps:[17,21,25],queues:[0,21,25],calls:[0],expires:[21,25]});
await run("unavailable",{mode:"busy",holds:[]});
await run("one-accepted",{mode:"success",queues:[0],calls:[0]});
await run("idempotent-provider",{mode:"dedup",holds:[0]});
await run("double-provider",{mode:"duplicate",holds:[0,0,4,4,8,8]});
await run("finish-late",{mode:"late",holds:[40,40,40]});
await run("strict",{variant:"strict",queues:first,expires:[]});
await run("inclusive",{variant:"inclusive",queues:nth(4),expires:[12]});
await run("remainder",{variant:"extra",calls:nth(4),expires:[16,20,24,28]});
await run("less-than-delay",{variant:"tiny",calls:[0],expires:times.slice(1)});
await run("equal-to-delay",{variant:"single",calls:[0],expires:times.slice(1)});
await run("shifted",{start:203,pumps:times.map(t=>t+203),queues:times.map(t=>t+203),calls:[203,207,211]});
await run("shorter-delay",{variant:"shorter",pumps:[0,3,6,9,12,15],queues:[0,3,6,9,12,15],calls:[0,3,6,9],expires:[12,15]});
await run("renewal",{variant:"renewal",calls:times,expires:[]});
await run("immediate",{variant:"immediate",pumps:repeat(0,8),queues:repeat(0,9),calls:repeat(0,8),allowPending:true});
await run("skewed-gate-only",{mode:"skew",calls:times,holds:[],expires:[]});
console.table(summary);
writeFileSync(join(folder,"summary.json"),JSON.stringify({facts,summary},null,2));
