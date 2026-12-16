// Bind a matching compiled peer for task prefixes before local handoff.
// Loading a Writer never grants the script permission to verify evidence.
import { requireThat } from "./load.mjs";
import { load } from "./recovery.mjs";
import { program } from "./upgrade-store.mjs";

export async function beforeHandoff(compiler, file, p, peerFile) {
  if (!p.machine.local) return p;
  requireThat(p.machine.local.role === "task", "A Writer needs a real caller queue");
  const pair = await load(compiler, file, false, peerFile);
  requireThat(pair.local?.task.compiled === p.info.digest, "Caller changed during peer selection");
  const peer = pair.writer.file;
  const writer = await program(compiler, peer, await program(compiler, peer));
  requireThat(pair.local.writer.compiled === writer.info.digest, "Writer changed during peer selection");
  return { ...p, replayWriter: writer.machine, info: { ...p.info, local: pair.local } };
}
