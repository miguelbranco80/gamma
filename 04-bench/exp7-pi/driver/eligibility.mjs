// Compare wake advice to the actual effect of forcing one pump. All edits
// below target private copies, including the experiment with a shared query.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { relink } from "./prototype.mjs";

const root = resolve(import.meta.dirname, "../../../runtime/src");
async function variant(tmp, mode) {
  const dir = join(tmp, mode);
  mkdirSync(dir);
  const src = join(dir, "runtime");
  cpSync(root, src, { recursive: true });
  const file = join(src, "sqlite-store.ts");
  let store = readFileSync(file, "utf8");
  const start = store.indexOf("  findDueTimers(instanceId:");
  const wake = store.indexOf("  deriveWake(instanceId:");
  const timer = store.indexOf("    const dueTimer =", wake);
  const end = store.indexOf("    if (dueTimer)", timer);
  assert.ok(start > 0 && start < wake && wake < timer && timer < end);
  const late = s => {
    assert.equal(s.split("due_at_ms <= ?").length, 2);
    return s.replace("due_at_ms <= ?", "due_at_ms < ?");
  };
  const shared = "    const dueTimer = this.findDueTimers(instanceId, now)[0];\n";
  const query = store.slice(timer, end);
  const advice = mode === "wake-only" ? late(query) : mode.startsWith("shared") ? shared : query;
  const selection = store.slice(start, wake);
  const action = ["pump-only", "shared-late"].includes(mode) ? late(selection) : selection;
  store = store.slice(0, start) + action + store.slice(wake, timer) + advice + store.slice(end);
  writeFileSync(file, store);
  const binding = join(dir, "proposal.ts");
  cpSync(join(tmp, "proposal.ts"), binding);
  return (await relink(binding)).createProposal;
}

async function at(create, offset) {
  let now = 1000;
  const Tools = {
    async begin() { return { tag: "Saved" }; },
    async review() { return { tag: "Checked", value: { first: "ONE", second: "TWO" } }; },
    async finish() { return { tag: "Saved" }; },
  };
  const c = create({ db: ":memory:", externals: { Tools }, nowMs: () => now });
  try {
    c.create("a", { id: "a" });
    await c.runner.pumpUntilQuiescent("a");
    c.approve("a");
    now += offset;
    const advertised = c.runner.wake("a").kind === "RunnableNow";
    const { timersFired } = await c.runner.pump("a");
    assert.equal(c.get("a").state.tag, timersFired ? "Done" : "Delaying");
    return [advertised, timersFired === 1];
  } finally { await c.close(); }
}

export async function compare(tmp) {
  for (const [mode, equality] of [
    ["current", [true, true]], ["wake-only", [false, true]], ["pump-only", [true, false]],
    ["shared", [true, true]], ["shared-late", [false, false]],
  ]) {
    const create = await variant(tmp, mode);
    assert.deepEqual(await at(create, 29), [false, false]);
    const pair = await at(create, 30);
    assert.deepEqual(pair, equality);
    assert.deepEqual(await at(create, 31), [true, true]);
    console.log(mode, "at 30ms: runnable", pair[0], "fired", pair[1]);
  }
}
