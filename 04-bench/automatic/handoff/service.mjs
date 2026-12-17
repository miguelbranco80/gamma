import { DatabaseSync } from "node:sqlite";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

export const id = "opening-night";
const seat = "Stalls C7";
const method = "BoxOffice.hold";
export async function open(folder, build, mode, start = 0, reboot = false, enforceClockOrder) {
  const { createTicket } = await import(pathToFileURL(resolve(build,"ticket.ts")).href);
  const provider = new DatabaseSync(join(folder,"provider.sqlite"));
  provider.exec(`
    CREATE TABLE IF NOT EXISTS handoffs (attempt INTEGER, gen INTEGER, at INTEGER, cutoff INTEGER, seat TEXT);
    CREATE TABLE IF NOT EXISTS holds (attempt INTEGER, at INTEGER, seat TEXT);
    CREATE TABLE IF NOT EXISTS transitions (event TEXT, state TEXT, at INTEGER);
  `);
  const record = provider.prepare("INSERT INTO holds VALUES (?, ?, ?)");
  const uniqueSeat = provider.prepare("INSERT INTO holds SELECT ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM holds WHERE seat = ?)");
  const handoff = provider.prepare("INSERT INTO handoffs VALUES (?, ?, ?, ?, ?)");
  const trace = provider.prepare("INSERT INTO transitions VALUES (?, ?, ?)");
  const clock = { now:start };
  const deferred = [];
  const reads = [];
  let client, lastSkew = 0;
  const nowMs = () => {
    let sampled = clock.now;
    if (client && ["claimCrash","tie","skew"].includes(mode)) {
      // Look at a claim only to schedule the simulated clock at the runner gate.
      const row = client.store.db.prepare("SELECT attempt_id AS n FROM outbox WHERE status='Dispatched'").get();
      if (row && row.n !== lastSkew) {
        lastSkew = row.n;
        if (mode === "claimCrash") process.exit(71);
        if (mode === "tie" && row.n === 1) sampled = clock.now = 12;
        if (mode === "skew" && sampled >= 12) sampled = 11;
      }
    }
    reads.push(sampled);
    return sampled;
  };
  const hold = async ({seat: requested}, ctx) => {
    assert.equal(requested,seat);
    assert.equal(ctx.instanceId,id);
    assert.equal(ctx.claimGen,1);
    assert.equal(ctx.timeoutMs,3);
    const n = ctx.attemptId;
    handoff.run(n, ctx.claimGen, clock.now, ctx.safeUntilMs, requested);
    const commit = () => record.run(n, clock.now, requested);
    if (mode === "stall") {
      // Let the managed runtime, not this adapter, win the real timeout race.
      ctx.signal.addEventListener("abort", () => { clock.now += ctx.timeoutMs; }, {once:true});
      return new Promise(()=>{});
    }
    if (mode === "rewindReply") {
      clock.now -= 4;
      return {tag:"Occupied"};
    }
    if (mode === "busy" || mode === "skew" || mode === "tie") return {tag:"Occupied"};
    if (mode === "late") deferred.push(commit);
    else if (mode === "dedup") uniqueSeat.run(n, clock.now, requested, requested);
    else commit();
    if (mode === "duplicate") commit();
    if (mode === "holdCrash") process.exit(71);
    if (mode === "success") return {tag:"Held"};
    return {tag:"TimedOut"};
  };
  client = createTicket({
    db:join(folder,"worker.sqlite"), bootId:typeof reboot === "string" ? reboot : reboot ? "new-boot" : "first-boot",
    nowMs, leaseDurationMs:100, enforceClockOrder,
    onTrace: s => trace.run(s.eventKind,s.stateTag,s.nowMs),
    externals:{BoxOffice:{hold}},
  });
  if (!reboot) client.create(id,{seat});
  function snapshot() {
    const get = (table, cols) => provider.prepare("SELECT " + cols + " FROM " + table + " ORDER BY rowid").all();
    const transitions = get("transitions","*");
    const handoffs = get("handoffs","*");
    const records = get("holds","*");
    const rows = client.store.db.prepare("SELECT attempt_id AS n, claim_gen AS gen, kind, status, safe_until_ms AS cutoff, readonly, timeout_ms AS timeout, payload_json AS payload FROM outbox ORDER BY attempt_id").all();
    const queues = transitions.filter(x=>x.state==="Requesting").map(x=>x.at);
    assert.equal(rows.length, queues.length);
    rows.forEach((row,i)=>{
      assert.equal(row.n, i+1);
      assert.equal(row.kind, method);
      assert.equal(row.readonly,0);
      assert.equal(row.timeout,3);
      assert.deepEqual(JSON.parse(row.payload),{seat});
    });
    return {queues,handoffs,records,transitions,rows,reads};
  }
  return {client,clock,snapshot,
    flush: ()=>deferred.splice(0).forEach(f=>f()),
    close: async()=>{await client.close(); provider.close();},
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [folder,build,mode] = process.argv.slice(2);
  const run = await open(folder, build, mode, 0, false, process.argv[5] === "ordered" ? true : undefined);
  await run.client.runner.pump(id);
  throw Error("Expected a process exit at an active claim");
}
