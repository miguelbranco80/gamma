import { DatabaseSync } from "node:sqlite";
import { createProposal } from "./proposal.ts";

const [mode, cut, clock, recipient] = process.argv.slice(2);
const id = "case-7";
const db = new DatabaseSync("effects.sqlite");
db.exec("CREATE TABLE IF NOT EXISTS log (id TEXT, kind TEXT, text TEXT) STRICT");
if (recipient === "keyed") {
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_final ON log(id) WHERE kind = 'after'");
}
const record = (id, kind, text) =>
  db.prepare("INSERT INTO log VALUES (?, ?, ?) ON CONFLICT DO NOTHING").run(id, kind, text);
function crash(point) {
  if (cut === point) process.kill(process.pid, "SIGKILL");
}

const Tools = {
  async begin({ id }) {
    record(id, "before", "before");
    crash("start");
    return { tag: "Saved" };
  },
  async review({ id }) {
    const items = ["one", "two"].map(x => x.toUpperCase());
    const child = process.env.PI_DEMO ? await (await import("./pi-review.mjs")).review(id) : "scripted";
    record(id, "child", child);
    crash("child");
    return { tag: "Checked", value: { first: items[0], second: items[1] } };
  },
  async finish({ id, text }) {
    record(id, "call", text);
    crash("before-write");
    record(id, "after", text);
    crash("after-write");
    return { tag: "Saved" };
  },
  async receipt({ id, text }) {
    const found = db.prepare("SELECT 1 FROM log WHERE id = ? AND kind = 'after' AND text = ?").get(id, text);
    record(id, "lookup", text);
    crash("lookup");
    return { tag: found ? "Found" : "Missing" };
  },
};

const steps = [];
const client = createProposal({
  db: "workflow.sqlite", externals: { Tools },
  nowMs: clock ? () => Number(clock) : Date.now,
  onTrace: ({ eventKind, stateTag }) => steps.push([eventKind, stateTag]),
});
try {
  if (mode === "start" || mode === "early") client.create(id, { id });
  const before = client.get(id);
  if (mode === "approve" || mode === "early") client.approve(id);
  if (client.get(id).state.tag === "Delaying") crash("timer");
  // A cold host only runs work advertised by wake(). No periodic rescue pump.
  for (let i = 0; i < 8 && client.runner.wake(id).kind === "RunnableNow"; i++)
    await client.runner.pump(id);
  const { state, wake } = client.get(id);
  if (state.tag === "Waiting") crash("approval");
  console.log(JSON.stringify({ before: before.state, initial: before.wake, state, wake, steps }));
} finally {
  await client.close();
  db.close();
}
