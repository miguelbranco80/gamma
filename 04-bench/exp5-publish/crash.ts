// Run only as a child of recovery.test.ts. Both stops leave a dispatched
// attempt in SQLite. Only one has already advanced the Git ref.
import { join } from "node:path";
import { Archive, EMPTY } from "./archive.ts";
import { adapters } from "./adapters.ts";
import { indexerProgram } from "./generated/indexer.ts";
import { openPublish } from "./generated/publish.ts";

const [root, window] = process.argv.slice(2);
if (!root || !["before", "after"].includes(window!)) throw new Error("Missing crash fixture");
const archive = new Archive(root);
const io = adapters(archive);
const apply = io.externals.Repository.apply;
io.externals.Repository.apply = async (args, ctx) => {
  if (window === "after") await apply(args, ctx);
  process.kill(process.pid, "SIGKILL");
  throw new Error("Expected process to stop");
};
const service = openPublish({ db: join(root, "tickets.sqlite"), writer: indexerProgram, ...io });
for (const author of ["A", "B"]) {
  service.for(author).submit("1", { channel: "notes", base: EMPTY, blob: archive.stage(Buffer.from(author)) });
}
await service.step();
service.flush();
await service.step();
await service.step();
throw new Error("Did not reach publication");
