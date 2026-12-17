// A second database survives a worker exit. Count adapter entries and
// saved messages independently. Neither the source reporter nor the
// worker infers one event from the other.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const id = "Saturday";
export async function open(folder, build, { bootId="after", cut, duplicate, wait }={}) {
  const {createCleanup,cleanupViews} = await import(pathToFileURL(build).href);
  const phone = new DatabaseSync(join(folder,"phone.sqlite"));
  phone.exec(`CREATE TABLE IF NOT EXISTS calls(attempt INTEGER, generation INTEGER);
    CREATE TABLE IF NOT EXISTS messages(teams INTEGER);`);
  const handoff = phone.prepare("INSERT INTO calls VALUES (?,?)");
  const save = phone.prepare("INSERT INTO messages VALUES (?)");
  const clock = {now:0};
  let client;
  function nowMs() {
    if (cut==="claimed" && client && !client.store.db.isTransaction &&
        client.store.db.prepare("SELECT 1 FROM outbox WHERE kind='Phone.text' AND status='Dispatched'").get()) {
      process.exit(71);
    }
    return clock.now;
  }
  client = createCleanup({
    db:join(folder,"worker.sqlite"),bootId,nowMs,leaseDurationMs:3,
    externals:{
      Desk:{count:async()=>({tag:"SignedUp",value:9})},
      Phone:{async text({teams},ctx) {
        handoff.run(ctx.attemptId,ctx.claimGen);
        if (cut==="started") process.exit(71);
        save.run(teams);
        if (duplicate) save.run(teams);
        if (cut==="saved") process.exit(71);
        if (wait) await wait();
        return {tag:"Accepted"};
      }},
    },
  });
  async function queue() {
    client.create(id,{site:"Hill",date:"2027-01-09",captain:"Lee"});
    await client.runner.pump(id);
    client.choose(id,{narrow:true});
    assert.deepEqual(cleanupViews.v1(client.get(id).state),{message:"Texting",teams:5});
  }
  function result() {
    const rows = client.store.db.prepare("SELECT attempt_id,claim_gen,status FROM outbox WHERE kind='Phone.text' ORDER BY attempt_id").all();
    return {
      board:cleanupViews.v1(client.get(id).state),
      rows:rows.map(r=>[r.attempt_id,r.claim_gen,r.status]),
      calls:phone.prepare("SELECT * FROM calls ORDER BY rowid").all().map(r=>[r.attempt,r.generation]),
      messages:phone.prepare("SELECT teams FROM messages ORDER BY rowid").all().map(r=>r.teams),
    };
  }
  async function close() {
    try { await client.close(); } finally { phone.close(); }
  }
  return { client, clock, queue, result, close, pump:()=>client.runner.pump(id) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [dir,build,cut] = process.argv.slice(2);
  const worker = await open(dir,build,{bootId:"before",cut});
  await worker.queue();
  if (cut==="queued") process.exit(71);
  await worker.pump();
  throw Error("Expected an abrupt worker exit");
}
