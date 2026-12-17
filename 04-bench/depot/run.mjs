import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { start, histories } from "./histories.mjs";
import { key, apply, hosts } from "./recipe.mjs";

const root = import.meta.dirname;
const packet = join(root, "packet");
const gamma = join(root, "../../compiler/bin/gamma");
const files = ["BRIEF.md", "baseline.gamma", ...key.map(row => row.id + ".gamma")];
assert.deepEqual(readdirSync(packet).sort(), files.sort());
assert.equal(new Set(key.map(row => row.id)).size, 20);
assert.equal(key.filter(row => row.equivalent).length, 6);
const source = readFileSync(join(packet, "baseline.gamma"), "utf8");
const variants = new Set();
for (const edit of key) {
  assert.match(edit.id, /^[a-f0-9]{12}$/);
  const content = readFileSync(join(packet, edit.id + ".gamma"), "utf8");
  assert.equal(content, apply(source, edit));
  assert.notEqual(content, source);
  variants.add(content);
}
assert.equal(variants.size, 20);

// A local recipient keeps attempted requests and accepted rows separately.
// It never reads the worker's database, public results or expected requests.
function openRegister(path, fault) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE IF NOT EXISTS calls (sheet TEXT, body TEXT);
    CREATE TABLE IF NOT EXISTS entries (sheet TEXT, ticket TEXT, body TEXT);
  `);
  const insert = db.prepare("INSERT INTO entries VALUES (?, ?, ?)");
  return {
    record(sheet, body, stale) {
      const json = JSON.stringify(body);
      db.prepare("INSERT INTO calls VALUES (?, ?)").run(sheet, json);
      if (stale) return { tag: "Stale" };
      const ticket = "VR-" + sheet;
      insert.run(sheet, ticket, json);
      if (fault === "double-insert") insert.run(sheet, ticket + "-copy", json);
      return { tag: "Filed", value: ticket };
    },
    requests(sheet) {
      return db.prepare("SELECT body FROM calls WHERE sheet=? ORDER BY rowid")
        .all(sheet).map(row => JSON.parse(row.body));
    },
    entries(sheet) {
      return db.prepare("SELECT ticket, body FROM entries WHERE sheet=? ORDER BY rowid")
        .all(sheet).map(row => ({ ticket: row.ticket, body: JSON.parse(row.body) }));
    },
    close: () => db.close(),
  };
}

const interruption = new Error("Transport stopped after the register committed");
const cases = histories.map((history, i) => ({ ...history, id: "S" + (100 + i) }));
const byId = new Map(cases.map(item => [item.id, item]));
const display = (instruction, ticket = "") => ({ instruction, ticket });

class Difference extends Error {
  constructor(observation, expected, actual) {
    super(observation);
    this.detail = { observation, expected, actual };
  }
}
function expect(observation, expected, actual) {
  if (!isDeepStrictEqual(expected, actual)) throw new Difference(observation, expected, actual);
}

async function exercise(app, dir, label, fault) {
  const db = join(dir, label + ".sqlite");
  const live = new Set(cases);
  const differences = [];

  // Every phase starts a new client and recipient connection over the same files.
  async function phase(action) {
    const register = openRegister(db + ".register", fault);
    const Register = {
      async file(request, context) {
        const { id, answer } = byId.get(context.instanceId);
        const reply = register.record(id, request, answer === "Stale");
        if (answer === "Interrupt") throw interruption;
        if (answer === "TimedOut") return { tag: "TimedOut" };
        if (fault === "wrong-ticket" && reply.tag === "Filed") reply.value = "VR-999";
        return reply;
      },
    };
    const client = app.createCycleCount({ db, externals: { Register } });
    const read = id => app.cycleCountViews.v1(client.get(id).state);
    try {
      for (const item of live) {
        try {
          await action(client, read, item, register);
        } catch (error) {
          if (!(error instanceof Difference)) throw error;
          differences.push({ history: item.name, ...error.detail });
          live.delete(item);
        }
      }
    } finally {
      await client.close();
      register.close();
    }
  }

  function dispatch(client, read, item, index) {
    const [method, data, instruction] = item.inputs[index];
    client[method](item.id, data, { eventId: item.id + "-" + index });
    expect("input " + (index + 1), display(instruction), read(item.id));
  }

  await phase((client, read, item) => {
    client.create(item.id, start);
    expect("opening", display("Count"), read(item.id));
    dispatch(client, read, item, 0);
  });
  await phase((client, read, item) => {
    expect("resumed", display(item.inputs[0][2]), read(item.id));
    for (let i = 1; i < item.inputs.length; i++) dispatch(client, read, item, i);
  });
  await phase(async (client, read, item, register) => {
    expect("before delivery", display(item.inputs.at(-1)[2]), read(item.id));
    expect("premature calls", [], register.requests(item.id));
    if (item.answer === "Interrupt") {
      await assert.rejects(client.runner.pump(item.id), error => error === interruption);
      expect("interrupted", display("Filing"), read(item.id));
    } else {
      await client.runner.pump(item.id);
    }
  });
  await phase(async (client, read, item) => {
    await client.runner.pumpUntilQuiescent(item.id, 4);
    expect("remaining work", "Blocked", client.get(item.id).wake.kind);
  });
  await phase((client, read, item, register) => {
    const ticket = "VR-" + item.id;
    const filed = item.request && item.answer !== "Stale";
    expect("requests", item.request ? [item.request] : [], register.requests(item.id));
    expect("entries", filed ? [{ ticket, body: item.request }] : [], register.entries(item.id));
    expect("display", display(item.final, item.final === "Filed" ? ticket : ""), read(item.id));
  });
  return differences;
}

const work = mkdtempSync(join(root, ".run-"));
try {
  async function compile(label) {
    const out = join(work, label + ".ts");
    execFileSync(gamma, ["build", join(packet, label + ".gamma"), out, "--local"]);
    return import(pathToFileURL(out).href);
  }
  const baseline = await compile("baseline");
  assert.deepEqual(await exercise(baseline, work, "baseline"), []);
  console.log("Baseline matched all " + histories.length + " histories across five opens.");
  for (const edit of [...key, ...hosts]) {
    const host = hosts.includes(edit);
    const app = host ? baseline : await compile(edit.id);
    const differences = await exercise(app, work, edit.id, host ? edit.id : undefined);
    if (edit.equivalent) {
      assert.deepEqual(differences, [], edit.id);
    } else {
      const witness = differences.find(d => d.history === edit.history);
      assert.equal(witness?.observation, edit.observation, edit.id + ": " + JSON.stringify(differences));
      if (process.argv.includes("--details")) console.log(edit.id, JSON.stringify(witness));
    }
  }
  console.log("All 6 rewrites matched. All 14 source faults and both host faults produced the expected differences.");
} finally {
  rmSync(work, { recursive: true, force: true });
}
