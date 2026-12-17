// Exit without closing either database. Only the local worker file is
// available to recovery. The independent recipient accepts every call.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

export const id = "one";
export async function open(dir, module, {bootId, now, cut, hold}) {
  const api = await import(pathToFileURL(module).href);
  const recipient = new DatabaseSync(join(dir,"recipient.sqlite"));
  recipient.exec(`
    CREATE TABLE IF NOT EXISTS calls (boot TEXT, attempt INTEGER, generation INTEGER, at INTEGER, timeout INTEGER);
    CREATE TABLE IF NOT EXISTS saves (body TEXT);
  `);
  async function send(body, ctx) {
    recipient.prepare("INSERT INTO calls VALUES (?,?,?,?,?)").run(
      bootId, ctx.attemptId, ctx.claimGen, now(), ctx.timeoutMs);
    if (hold) return hold(ctx);
    const saved = recipient.prepare("INSERT INTO saves VALUES (?)").run(JSON.stringify(body));
    if (cut === "saved") process.exit(73);
    return api.createRally ? {tag:"Saved", value:body.score} :
      {tag:"Posted", value:"/exhibits/"+saved.lastInsertRowid};
  }

  let client;
  const events = [];
  const create = api.createRally ?? api.createExcerpt;
  const view = (api.rallyViews ?? api.excerptViews).v1;
  client = create({
    db:join(dir,"worker.sqlite"), exclusiveRecovery:true, enforceClockOrder:true, bootId,
    externals:{Board:{post:send}, Gallery:{publish:send}},
    onTrace(step) {
      // Post-commit observer. Also catches the alarm path inside pump.
      if (cut === "pending" && step.activeOutboxKind !== "NONE") process.exit(71);
      events.push(step.eventKind);
    },
    nowMs() {
      // executeClaim samples the clock after COMMIT, before execSend.
      const db = client?.store.db;
      if (cut === "claimed" && db && !db.isTransaction &&
          db.prepare("SELECT 1 FROM outbox WHERE status='Dispatched'").get()) process.exit(72);
      return now();
    },
  });
  return {
    client, events, view:()=>view(client.get(id).state),
    async close() { try { await client.close(); } finally { recipient.close(); } },
  };
}

if (process.argv[1] === import.meta.filename) {
  const [dir,module,route,cut] = process.argv.slice(2);
  let at = 0;
  const {client} = await open(dir,module,{bootId:"first",now:()=>at,cut});
  if (route === "consent") {
    const clip = {start:13,stop:31,named:false};
    client.create(id,{tape:"OH-214",length:130,speaker:"Éloïse"});
    client.suggest(id,{clip},{eventId:"draft"});
    at = 89_999;
    client.consent(id,{who:"Éloïse",clip},{eventId:"ok"});
  } else {
    const entry = {heat:"E-5",bib:"R17"};
    client.create(id,{...entry,first:{elapsed:39502,misses:2}});
    at = route === "alarm" ? 90_000 : 89_999;
    if (route === "report") client.second(id,{...entry,run:{elapsed:42002,misses:1}},{eventId:"run"});
  }
  await client.runner.pump(id);
  throw Error("Expected an abrupt exit at "+cut);
}
