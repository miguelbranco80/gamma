// One managed worker per process. The parent never pumps the runner.
// A separate, non-deduplicating SQLite log counts every observable effect.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

const here = import.meta.dirname;
const key = "case-7";
const record = "after:ONE,TWO";

async function worker(binding, cut, clock) {
  const { createProposal } = await import(binding);
  mock.timers.enable({ apis: ["Date", "setTimeout"], now: Number(clock) });
  const log = new DatabaseSync("recipient.sqlite");
  log.exec("CREATE TABLE IF NOT EXISTS ledger (op TEXT, value TEXT, at_ms INTEGER) STRICT");
  function save(op, value = key) {
    log.prepare("INSERT INTO ledger VALUES (?, ?, ?)").run(op, value, Date.now());
  }
  function point(name) {
    if (name !== cut) return;
    writeFileSync("last-cut", name);
    process.kill(process.pid, "SIGKILL");
  }
  const errors = [];
  const client = createProposal({
    db: "machine.sqlite",
    externals: { Tools: {
      async begin() { save("begin"); point("begin"); return { tag: "Saved" }; },
      async review() {
        save("review");
        point("review");
        return { tag: "Checked", value: { first: "ONE", second: "TWO" } };
      },
      async finish({ text }) {
        save("call", text);
        point("send");
        save("write", text);
        point("saved");
        return { tag: "Saved" };
      },
      async receipt({ text }) {
        const found = log.prepare("SELECT 1 FROM ledger WHERE op='write' AND value=?").get(text);
        save("lookup", text);
        point("lookup");
        return { tag: found ? "Found" : "Missing" };
      },
    } },
    onPumpError: e => errors.push(e.message),
    onTrace({ stateTag }) { point(stateTag); },
  });
  try {
    if (!client.get(key)) client.create(key, { id: key });
    client.start();
    await turn();
    if (client.get(key).state.tag === "Waiting") {
      save("approval");
      client.approve(key);
      await turn();
    }
    mock.timers.tick(30);
    await turn();
    assert.deepEqual(errors, []);
    const { state, wake } = client.get(key);
    assert.equal(wake.kind, "Blocked");
    console.log(state.tag);
  } finally {
    await client.close();
    log.close();
    mock.timers.reset();
  }
}

const normal = ["Starting", "begin", "Reviewing", "review", "Waiting", "Delaying", "Recording", "send", "saved", "Done"];
function continuations(cut) {
  if (cut === "begin" || cut === "review") return ["NeedsReview"];
  if (cut === "send" || cut === "saved") return ["Looking", "lookup", cut === "send" ? "NeedsReview" : "Done"];
  return normal.slice(normal.indexOf(cut) + 1);
}

function run(root, binding, cuts, replay = false) {
  const dir = mkdtempSync(join(root, "boot-"));
  const msg = JSON.stringify(cuts);
  function boot(cut, i) {
    writeFileSync(join(dir, "last-cut"), "");
    const proc = spawnSync(process.execPath, [import.meta.filename, "worker", binding, cut, String(1000 + i * 31)],
      { cwd: dir, timeout: 10000, encoding: "utf8" });
    assert.ifError(proc.error);
    assert.equal(proc.signal ?? proc.status, cut ? "SIGKILL" : 0, msg + proc.stderr + proc.stdout);
    assert.equal(readFileSync(join(dir, "last-cut"), "utf8"), cut, msg);
    return proc.stdout.trim();
  }
  cuts.forEach(boot);
  const early = cuts.includes("begin") || cuts.includes("review");
  const missing = cuts.includes("send");
  const expected = early || missing ? "NeedsReview" : "Done";
  assert.equal(boot("", cuts.length), expected, msg);

  const log = new DatabaseSync(join(dir, "recipient.sqlite"), { readOnly: true });
  const store = new DatabaseSync(join(dir, "machine.sqlite"), { readOnly: true });
  try {
    const rows = log.prepare("SELECT * FROM ledger ORDER BY rowid").all();
    const ops = ["begin"];
    if (!cuts.includes("begin")) ops.push("review");
    if (!early) {
      ops.push("approval", "call");
      if (!missing) ops.push("write");
      if (replay) ops.push("call", "write");
      else if (missing || cuts.includes("saved")) {
        ops.push("lookup");
        for (const name of cuts) if (name === "lookup") ops.push("lookup");
      }
    }
    assert.deepEqual(rows.map(r => r.op), ops, msg);
    const approval = rows.find(r => r.op === "approval");
    for (const row of rows.filter(r => ["call", "write", "lookup"].includes(r.op))) {
      assert.equal(row.value, record, msg);
      assert.ok(row.at_ms >= approval.at_ms + 30, msg);
    }
    assert.equal(store.prepare("SELECT COUNT(*) AS n FROM timers WHERE status='Active'").get().n, 0, msg);
    assert.equal(store.prepare("SELECT COUNT(*) AS n FROM outbox WHERE status IN ('Pending','Dispatched')").get().n, 0, msg);
    return { cuts, state: expected, operations: ops };
  } finally { log.close(); store.close(); }
}

function suite() {
  const root = mkdtempSync(join(tmpdir(), "gamma-reboots-"));
  try {
    const source = readFileSync(join(here, "../proposal.gamma"), "utf8");
    function build(name, code) {
      const file = join(root, name + ".gamma");
      const binding = join(root, name + ".ts");
      writeFileSync(file, code);
      execFileSync(resolve(here, "../../../compiler/bin/gamma"), ["build", file, binding, "--local"]);
      return binding;
    }
    const real = build("proposal", source);
    const paths = [[], ...normal.map(c => [c]),
      ...normal.flatMap(c => continuations(c).map(d => [c, d])),
      ["saved", "lookup", "lookup"], ["send", "lookup", "lookup"]];
    const histories = paths.map(cuts => run(root, real, cuts));
    const blind = build("replay", source.replace("send Tools.receipt", "send Tools.finish")
      .replace("enter Looking", "enter Recording"));
    const mutant = run(root, blind, ["saved"], true);
    assert.equal(mutant.operations.filter(op => op === "write").length, 2);
    assert.equal(histories.length, 49);
    const kills = histories.reduce((n, h) => n + h.cuts.length, 0);
    assert.equal(kills, 88);
    const file = process.argv[2];
    if (file) writeFileSync(file, JSON.stringify({ histories, mutant }, null, 2) + "\n", { flag: "wx" });
    console.log(histories.length, "managed histories,", kills, "process kills, blind retry duplicated one write");
  } finally { rmSync(root, { recursive: true, force: true }); }
}

if (process.argv[2] === "worker") await worker(...process.argv.slice(3));
else suite();
