import { lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { archiveViews, createArchive } from "./generated.ts";
import { createVault, destination, snapshot } from "./adapters.mjs";

const usage = `Usage:
  node archive.mjs init
  node archive.mjs put ID FILE
  node archive.mjs status ID
  node archive.mjs resume ID
  node archive.mjs check ID
Use ARCHIVE_HOME to select a private directory (default .archive).`;

export function initialize(home) {
  for (const dir of [home, join(home, "files")]) {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    if (!lstatSync(dir).isDirectory()) throw new Error("Expected a real directory at " + dir);
  }
}

// Direct machine clients need one recovery owner. Hold a separate database
// write transaction until close. The OS releases it even on abrupt exit.
export async function withArchive(home, vault, work) {
  if (!lstatSync(home, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Archive not initialized. Run node archive.mjs init first.");
  }
  const owner = new DatabaseSync(join(home, "owner.sqlite"));
  try {
    owner.exec("BEGIN IMMEDIATE");
    const client = createArchive({ db: join(home, "jobs.sqlite"), externals: { Vault: vault } });
    try { return await work(client); } finally { await client.close(); }
  } finally {
    owner.close();
  }
}

function status(client, id) {
  const saved = client.get(id);
  return saved ? archiveViews.v1(saved.state) : null;
}

async function run(args) {
  const [command, id, file] = args;
  const home = resolve(process.env.ARCHIVE_HOME || ".archive");
  if (args.length === 0 || command === "--help") {
    console.log(usage);
    return 0;
  }
  if (command === "init" && args.length === 1) {
    initialize(home);
    console.log("Initialized", home);
    return 0;
  }
  if (command === "put" ? args.length !== 3 :
      !["resume", "status", "check"].includes(command) || args.length !== 2) {
    throw new Error(usage);
  }

  const target = destination(home, id);
  let problem;
  const vault = createVault(home, message => { problem = message; });
  return withArchive(home, vault, async client => {
    let current = status(client, id);
    // A fresh successful write or recovery already checked the digest.
    const verifyExisting = current?.phase === "archived" && command !== "status";
    if (command === "put") {
      const input = snapshot(file);
      if (current && current.digest !== input.sha256) {
        console.error("This ticket already names different bytes. Use a new ID.");
        return 2;
      }
      if (!current) {
        client.create(id, { id, ...input });
        current = status(client, id);
      }
    }
    if (!current) throw new Error("Unknown ticket " + id);

    // A finite invocation never spins forever against an unavailable volume.
    // Every next action, including a fresh publish, is selected by Gamma.
    if (command === "put" || command === "resume") {
      for (let i = 0; i < 5 && !["archived", "conflict"].includes(current.phase); i++) {
        await client.runner.pump(id);
        current = status(client, id);
        if (problem) break;
      }
    }

    const report = { id, ...current, target };
    if (verifyExisting) {
      const found = await vault.lookup({ ticket: id, digest: current.digest });
      report.verified = found.tag === "Found";
      if (!report.verified) {
        console.log(JSON.stringify(report));
        console.error("Archive check failed:", problem || found.tag);
        return 4;
      }
    }
    console.log(JSON.stringify(report));
    if (command === "status") return 0;
    if (current.phase === "conflict") {
      console.error("Destination occupied. No existing entry was replaced. Use a new ID.");
      return 2;
    }
    if (current.phase !== "archived") {
      if (problem) console.error(problem);
      console.error("Still pending. Retry with node archive.mjs resume " + id);
      return 3;
    }
    return 0;
  });
}

if (import.meta.main) {
  process.umask(0o077);
  try { process.exitCode = await run(process.argv.slice(2)); }
  catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
