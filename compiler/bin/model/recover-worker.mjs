// This process owns both files. Leave all connections and outstanding
// promises open. The parent requires SIGKILL *and* a matching checkpoint.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { requireThat } from "./load.mjs";
import { load, session } from "./recovery.mjs";

const { compiler, file, digest, dir, target } = JSON.parse(readFileSync(0, "utf8"));
const p = await load(compiler, file);
requireThat(p.digest === digest, "Program changed during replay");
let index = 0;
const run = session(p, {
  dir,
  hit(cut, info) {
    if (++index !== target.index) return;
    requireThat(cut === target.cut && info.kind === target.kind && info.state === target.state,
      "Different crash point on replay");
    const data = { cut, ...info, ...run.snapshot() };
    function kill() {
      writeFileSync(join(dir, "checkpoint.json"), JSON.stringify(data));
      process.kill(process.pid, "SIGKILL");
    }
    if (cut === "before-input-commit") run.killInTransaction(info.redeliver[0], kill);
    else kill();
  },
});
run.start(target.args);
for (const a of target.path) await run.apply(a);
throw Error("Crash point not reached");
