import { setTimeout as delay } from "node:timers/promises";
import { Audio } from "./audio.mjs";
import { compile } from "./build.mjs";

const [take, ...moves] = process.argv.slice(2);
if (!take || moves.some(m => !/^[@+-][0-9]+$/.test(m))) {
  console.error("Usage: node cue.mjs take.s16le [@frame | +frames | -frames] ...");
  process.exit(2);
}

const { createCueMeter, cueMeterViews } = await compile();
const client = createCueMeter({ db: ":memory:", externals: { Audio } });
try {
  client.create("cue", { take });
  for (const move of moves) {
    if (move.startsWith("@")) client.seek("cue", { frame: Number(move.slice(1)) });
    else client.jog("cue", { by: Number(move) });
  }
  await client.runner.pump("cue");
  while (client.get("cue").wake.kind === "DueAt") {
    await delay(Math.max(1, client.get("cue").wake.dueAtMs - Date.now()));
    await client.runner.pump("cue");
  }
  const result = cueMeterViews.v1(client.get("cue").state);
  console.log(JSON.stringify(result));
  if (["CannotRead", "TryAgain"].includes(result.tag)) process.exitCode = 1;
} finally {
  await client.close();
}
