// This process owns both files. Leave all connections and outstanding
// promises open. The parent requires SIGKILL *and* a matching checkpoint.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hash, requireThat, same } from "./load.mjs";
import { load, session } from "./recovery.mjs";

const { compiler, file, peerFile, digest, dir, target, restart } = JSON.parse(readFileSync(0, "utf8"));
const p = await load(compiler, file, false, peerFile);
requireThat(p.digest === digest, "Program changed during replay");
let index = 0;
const run = session(p, {
  dir, restart,
  hit(cut, info, before) {
    if (++index !== target.index) return;
    requireThat(cut === target.cut && info.kind === target.kind && info.state === target.state &&
        info.instanceId === target.instanceId &&
        (!cut.endsWith("-write") || target.slot===undefined || info.sibling===target.slot),
      "Different crash point on replay");
    const source = target.fromReply!==undefined ? "Reply" : target.fromCaller!==undefined ? "Caller" :
      target.fromFifo!==undefined ? "Deferred caller" : null;
    if (source) requireThat(same(target.claim,info.claim),source+" path changed the interrupted claim");
    const image = before ?? run.snapshot();
    if (source) requireThat(hash(JSON.stringify(image))===target.checkpoint,
      source+" path changed the saved rows or execution before the crash");
    const data = { cut, ...info, ...image };
    function kill() {
      writeFileSync(join(dir, "checkpoint.json"), JSON.stringify(data));
      process.kill(process.pid, "SIGKILL");
    }
    if (cut === "before-input-commit") run.killInTransaction(info.redeliver[0], kill);
    else if (cut === "before-assignment") run.killDuringAssignment(kill);
    else kill();
  },
});
run.start(target.args);
for (const a of target.path) await run.apply(a);
throw Error("Crash point not reached");
