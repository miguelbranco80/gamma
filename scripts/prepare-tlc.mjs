// Use the same release for local examples and CI. Publish only verified bytes.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const tools = resolve(import.meta.dirname, "../tools");
const jar = join(tools, "tla2tools.jar");
const url = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
const expected = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";

function check(file) {
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (hash !== expected) {
    throw new Error("TLC SHA-256 mismatch at " + file + ". No jar was installed. " +
      "Keep a different local jar elsewhere and set TLC_JAR to its absolute path if you want to use it.");
  }
}

function install() {
  if (existsSync(jar)) return check(jar);
  mkdirSync(tools, { recursive: true });
  const tmp = mkdtempSync(join(tools, "tlc-"));
  try {
    const candidate = join(tmp, "download.jar");
    if (process.env.TLC_ARCHIVE) copyFileSync(process.env.TLC_ARCHIVE, candidate);
    else {
      const dl = spawnSync("curl", ["--fail", "--location", "--retry", "3", "--retry-all-errors",
        "--connect-timeout", "10", "--max-time", "90", "--retry-max-time", "45", "--silent", "--show-error",
        "--output", candidate, url], { stdio: "inherit" });
      if (dl.error || dl.status !== 0) throw new Error("TLC download failed. Check curl and your connection or set TLC_ARCHIVE to a local copy.");
    }
    check(candidate);
    linkSync(candidate, jar);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  install();
  console.log("Verified TLC 2.19 in tools/tla2tools.jar. Use Java 21 and gamma verify.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
