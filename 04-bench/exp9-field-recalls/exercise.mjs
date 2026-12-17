import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const crashCode = 83;

async function connect(folder, fault, calls) {
  const { createRecall, recallViews } = await import(pathToFileURL(join(folder, "..", "client.ts")));
  const { openCrew } = await import(pathToFileURL(join(folder, "..", "crew.mjs")));
  const crew = openCrew(join(folder, "crew.sqlite"));
  const timeout = { tag: "TimedOut" };
  const Crew = {
    async dispatch(request) {
      const { serial, order } = request;
      calls.push(["dispatch", serial, order.notice, order.yard]);
      if (fault.mode === "offline") return timeout;
      if (fault.mode === "delay") {
        fault.delayed = request;
        return timeout;
      }
      const answer = await crew.dispatch(request);
      if (fault.mode === "crash") {
        writeSync(1, JSON.stringify(calls));
        process.exit(crashCode);
      }
      return fault.mode === "lost" ? timeout : answer;
    },
    async find(request) {
      calls.push(["find", request.serial, request.notice]);
      return fault.mode === "offline" ? timeout : crew.find(request);
    },
  };
  const client = createRecall({
    db: join(folder, "shop.sqlite"),
    exclusiveRecovery: true,
    externals: { Crew },
  });
  return {
    client,
    view: id => recallViews.v1(client.get(id).state),
    arrive: () => crew.dispatch(fault.delayed),
    async close() {
      await client.close();
      crew.close();
    },
  };
}

// A fresh worker claims the pending write. Exit after the crew's commit, before
// Gamma sees the answer. The parent must reopen both files from disk.
if (process.argv[2] === "--cut") {
  const session = await connect(process.argv[3], { mode: "crash" }, []);
  await session.client.runner.pump(process.argv[4]);
  throw new Error("The designated write never reached the crew");
}

export async function exercise(folder, { steps }) {
  const calls = [], views = [], serials = new Set();
  const fault = {};
  let session = await connect(folder, fault, calls);
  try {
    for (const [action, serial, value] of steps) {
      const { client } = session;
      switch (action) {
        case "open":
          serials.add(serial);
          client.create(serial, { serial, firstYard: value });
          break;
        case "move":
          client.move(serial, { yard: value });
          break;
        case "notice":
          client.notice(serial, { number: value });
          break;
        case "arrive":
          await session.arrive();
          break;
        case "pump":
          if (value === "crash") {
            await session.close();
            session = null;
            const child = spawnSync(process.execPath, [import.meta.filename, "--cut", folder, serial],
              { encoding: "utf8", timeout: 15_000 });
            assert.equal(child.status, crashCode, child.error?.message ?? child.stderr);
            calls.push(...JSON.parse(child.stdout));
            session = await connect(folder, fault, calls);
          } else {
            fault.mode = value;
            await client.runner.pump(serial);
          }
          break;
        default:
          throw new Error("Unknown step " + action);
      }
      views.push(session.view(serial));
    }
    const pending = [...serials].filter(id => session.client.get(id).wake.kind !== "Blocked");
    return { views, calls, rows: readOrders(folder), pending };
  } finally {
    await session?.close();
  }
}

function readOrders(folder) {
  const reader = new DatabaseSync(join(folder, "crew.sqlite"), { readOnly: true });
  try {
    return reader.prepare("SELECT id, serial, notice, yard FROM orders ORDER BY id").all()
      .map(r => [r.id, r.serial, r.notice, r.yard]);
  } finally {
    reader.close();
  }
}
