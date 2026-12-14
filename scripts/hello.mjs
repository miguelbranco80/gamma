// Bootstrap directly from source. No registry packages or proof tools required.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "compiler/bin/gamma");
function run(cmd, args, cwd = root) {
  const child = spawnSync(cmd, args, { cwd, stdio: args[0] === "new" ? ["ignore", "ignore", "inherit"] : "inherit" });
  if (child.error?.code === "ENOENT") throw new Error("Missing " + cmd + ". Install Rust with Cargo and open a new terminal.");
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error("Could not finish " + args[0] + ".");
}

function main() {
  if (Number(process.versions.node.split(".")[0]) < 24) throw new Error("Use Node 24 or newer.");
  const args = process.argv.slice(2);
  if (args.length > 1 || args[0]?.startsWith("-")) throw new Error("Usage: npm run hello -- [NEW_DIRECTORY]");
  run("cargo", ["build", "--release", "--locked", "--manifest-path", "compiler/Cargo.toml"]);
  const temp = args.length ? undefined : mkdtempSync(join(tmpdir(), "gamma-hello-"));
  const dir = temp ? join(temp, "parcel") : resolve(args[0]);
  try {
    run(cli, ["new", dir]);
    run(cli, ["build", "main.gamma", "generated.ts", "--local"], dir);
    run(process.execPath, ["demo.mjs"], dir);
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
  console.log(temp ? "\nTo keep a copy run npm run hello -- my-desk" :
    "\nOpen " + join(dir, "main.gamma") + "\nFrom the Gamma checkout run export PATH=\"$PWD/compiler/bin:$PATH\" then enter the new project and run npm test.");
}

try { main(); }
catch (err) { console.error("Gamma:", err.message); process.exitCode = 1; }
