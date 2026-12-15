import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRunner, SqliteGammaStore } from "@gamma/runtime";
import { capture } from "./capture.mjs";
import { project } from "../verify-program.mjs";

export const day = 86_400_000, began = 1_231_037;
export const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
export const pay = "Bank.bank_payout";

export async function program(t) {
  const { verify, build, dir } = project(t);
  writeFileSync(join(dir, "approval.gamma"), read("exp2-payout/approval.gamma"));
  const { report } = verify(read("exp2-payout/payout.gamma"), read("exp2-payout/payout.policy"),
    "bounded", "--fixed-window", pay + "=6d");
  return { report, machine: (await build()).payoutFlowMachine, dir };
}

// Open a fresh connection and boot identity on either side of each pause.
// The observer survives. All production state must come from SQLite.
export function schedule(machine, execSend, path, verifyContext) {
  let now = began, boot = 0;
  const nowMs = () => now;
  const observed = capture("one", machine, { execSend, execEmit() {} }, nowMs);
  return {
    at(time) { assert(time >= now); now = time; },
    nowMs,
    async open(fn) {
      const store = new SqliteGammaStore({ dbPath: path, bootId: String(++boot), nowMs, verifyContext, onTrace: observed.onTrace });
      const worker = createRunner(observed.machine, store, observed.effects);
      try {
        await fn(worker, store);
        return observed.snapshot(store);
      } finally { store.close(); }
    },
  };
}
