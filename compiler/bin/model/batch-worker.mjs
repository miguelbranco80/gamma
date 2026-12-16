import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { batchPlan } from "./batch-plan.mjs";
import { probeBatch } from "./batch-probe.mjs";
import { hash, requireThat } from "./load.mjs";
import { ordinary } from "./recurrence-store.mjs";
import { load } from "./recovery.mjs";

const { compiler, local, compiled, digest, dir, cut, slot } = JSON.parse(readFileSync(0, "utf8"));
const pair = await load(compiler, local.task.file, false, local.writer.file);
requireThat(pair.digest === compiled, "Local programs changed before interruption");
const program = await ordinary(compiler, pair);
const plan = await batchPlan(program);
requireThat(hash(JSON.stringify(plan)) === digest, "Batch schedule changed before interruption");
await probeBatch(program, plan, join(dir, "batch.sqlite"), marker => {
  if (marker.cut !== cut || marker.slot !== slot) return;
  writeFileSync(join(dir, "checkpoint.json"), JSON.stringify(marker), { flag: "wx" });
  process.kill(process.pid, "SIGKILL");
});
throw Error("Two-ticket interruption not reached");
