// CLI over the compiled task. Keep bytes out of workflow snapshots.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { adapters } from "./adapters.ts";
import { Archive, EMPTY } from "./archive.ts";
import { openPublish } from "./generated/publish.ts";
import { indexerProgram } from "./generated/indexer.ts";

function usage(): never {
  throw new Error("Use init DIR | head DIR CHANNEL | read DIR CHANNEL | stage DIR FILE | " +
    "put DIR AUTHOR ID CHANNEL BASE FILE | resume DIR AUTHOR ID | cancel DIR AUTHOR ID");
}

async function main() {
  const [verb, root, ...args] = process.argv.slice(2);
  if (!root || !verb) usage();
  if (verb === "init" && !args.length) { Archive.init(root); return; }
  const archive = new Archive(root);
  if (args.length === 1) {
    const [name] = args;
    if (verb === "stage") return console.log(archive.stage(readFileSync(name!)));
    if (verb === "read") { process.stdout.write(archive.read(name!)); return; }
    if (verb === "head") return console.log(archive.head(name!));
  }
  if (verb === "put" ? args.length !== 5 : !["resume", "cancel"].includes(verb) || args.length !== 2) usage();
  const [author, id, channel, base, file] = args;
  if (!author || !id) usage();
  if (verb === "put" && (!channel || (base !== EMPTY && !/^[a-f0-9]{40}$/.test(base!)))) usage();
  const service = openPublish({ db: join(root, "tickets.sqlite"), writer: indexerProgram, ...adapters(archive) });
  try {
    const client = service.for(author);
    const ticket = verb === "put"
      ? client.submit(id, { channel: channel!, base: base!, blob: archive.stage(readFileSync(file!)) })
      : client.resume(id);
    if (verb === "cancel") ticket.cancel();
    for (let i = 0; ticket.status("v1").status === "Pending" && i < 64; i++) {
      service.flush();
      if (await service.step() === 0) break;
    }
    const result = ticket.status("v1");
    console.log(JSON.stringify(result));
    if (result.status === "Pending") process.exitCode = 2;
  } finally { await service.close(); }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
