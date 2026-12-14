import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

export async function withVisits(run) {
  const dir = mkdtempSync(join(import.meta.dirname, ".visits-"));
  const db = join(dir, "visits.sqlite");
  function cli(action, id) {
    const output = execFileSync(process.execPath, ["cli.mjs", action, id], {
      cwd: import.meta.dirname,
      env: { ...process.env, VISIT_DB: db },
      encoding: "utf8",
      stdio: "pipe",
      timeout: 10000,
    });
    return JSON.parse(output);
  }
  try {
    return await run(cli, db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
