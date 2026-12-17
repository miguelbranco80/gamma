import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { histories, expected } from "./histories.mjs";

// A separate playout database. Insert-only rows make a retry safe even if
// the original request crosses a read that failed to find it.
function open(dir, createDesk) {
  const db = new DatabaseSync(join(dir, "playout.db"));
  db.exec(`
    CREATE TABLE IF NOT EXISTS cuts (cue TEXT PRIMARY KEY, body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS calls (body TEXT NOT NULL);
  `);
  const record = (...call) => db.prepare("INSERT INTO calls VALUES (?)").run(JSON.stringify(call));
  const get = cue => JSON.parse(db.prepare("SELECT body FROM cuts WHERE cue=?").get(cue)?.body ?? "null");
  const insert = cut => db.prepare("INSERT INTO cuts VALUES (?,?) ON CONFLICT DO NOTHING")
    .run(cut.cue, JSON.stringify(cut));
  let fault, late;
  const Playout = {
    async add({ cut }) {
      record("add", cut);
      if (fault === "delay") late = cut;
      if (fault === "delay" || fault === "drop") return { tag: "TimedOut" };
      insert(cut);
      if (fault === "crash") process.exit(73);
      if (fault === "lose") return { tag: "TimedOut" };
      return { tag: isDeepStrictEqual(get(cut.cue), cut) ? "Added" : "Taken" };
    },
    async find({ cue }) {
      record("find", cue);
      if (fault === "timeout") return { tag: "TimedOut" };
      const value = get(cue);
      if (late) { insert(late); late = undefined; }
      return value ? { tag: "Found", value } : { tag: "Missing" };
    },
  };
  const client = createDesk({ db: join(dir, "desk.db"), exclusiveRecovery: true, externals: { Playout } });
  const read = sql => db.prepare(sql).all().map(row => JSON.parse(row.body));
  return {
    insert, client,
    rows: () => read("SELECT body FROM cuts ORDER BY cue"),
    calls: () => read("SELECT body FROM calls ORDER BY rowid"),
    async pump(mode) { fault = mode; await client.runner.pump("show"); },
    async close() { await client.close(); db.close(); },
  };
}

export async function observe(binding, { args, initial, steps }) {
  const { createDesk, deskViews } = await import(pathToFileURL(binding));
  const dir = mkdtempSync(join(dirname(binding), ".radio-"));
  let host = open(dir, createDesk);
  const trace = [];
  try {
    if (initial) host.insert(initial);
    for (const [action] of steps) {
      const before = host.calls().length;
      const [op, who] = action.split(" ");
      switch (op) {
        case "submit": host.client.create("show", args); break;
        case "sign": host.client.sign("show", { dj: who }); break;
        case "pull": host.client.pull("show", { by: who }); break;
        case "crash":
        case "restart": {
          await host.close();
          let workerExit;
          if (op === "crash") {
            const child = spawnSync(process.execPath,
              [import.meta.filename, "--child", binding, dir], { encoding: "utf8", timeout: 10000 });
            workerExit = child.status;
            if (child.status !== 73 && child.status !== 0) throw child.error ?? Error(child.stderr);
          }
          host = open(dir, createDesk);
          if (op === "crash") {
            const wrote = host.calls().slice(before).some(([kind]) => kind === "add");
            assert.equal(workerExit, wrote ? 73 : 0, "worker must exit in the write adapter");
          }
          break;
        }
        case "step": case "drop": case "lose": case "timeout": case "delay":
          await host.pump(op);
          break;
        default: throw Error("Unknown action " + op);
      }
      const view = deskViews.v1(host.client.get("show").state);
      trace.push({ action, view, calls: host.calls().slice(before), rows: host.rows() });
    }
    return trace;
  } finally {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  if (process.argv[2] === "--child") {
    const { createDesk } = await import(pathToFileURL(process.argv[3]));
    const host = open(process.argv[4], createDesk);
    await host.pump("crash");
    await host.close();
  } else {
    const binding = resolve(process.argv[2] ?? "generated.ts");
    for (const history of histories) {
      assert.deepStrictEqual(await observe(binding, history), expected(history), history.name);
    }
    console.log(histories.length + " histories passed");
  }
}
