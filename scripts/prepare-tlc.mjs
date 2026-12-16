// The upstream release URL moves. Pin the source for CI and allow only
// reviewed binary archives for fast local installation. Never overwrite.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const tools = resolve(import.meta.dirname, "../tools");
const jar = join(tools, "tla2tools.jar");
const url = "https://github.com/tlaplus/tlaplus/releases/download/v1.8.0/tla2tools.jar";
const revision = "7c00e6c4f31e587b17fdd8a9a619ddd150d2bd6e";
const releases = new Map([
  ["b6cd3c359d6b9f5ee8af6699fb8e0e87606cbbff644954fbe79fd8f4b68da6f7", revision],
  ["23fd7a13617b05a86f2ed3de0d86776968fa1f4096bbff2f5db98190728d091d", "5e4bb0c6d36f18541dce9c5b22bc077b8445d5ff"],
]);

function check(file) {
  const hash = createHash("sha256").update(readFileSync(file)).digest("hex");
  if (!releases.has(hash)) {
    throw new Error("TLC SHA-256 mismatch at " + file + " (" + hash + "). No jar was installed. " +
      "For a new installation run npm run tools:tlc -- --source with Git, Apache Ant and JDK 21. " +
      "To use a local build, skip installation and set TLC_JAR to its absolute path.");
  }
  return releases.get(hash);
}

function build(tmp) {
  function run(name, ...args) {
    const r = spawnSync(name, args, { cwd: tmp, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (r.error || r.status !== 0) throw new Error(name + " failed building TLC. " + (r.error ?? r.stdout.slice(-2000)));
    return r.stdout.trim();
  }
  run("ant", "-version");
  const dir = "tlatools/org.lamport.tlatools";
  run("git", "init", "-q");
  run("git", "remote", "add", "upstream", "https://github.com/tlaplus/tlaplus.git");
  run("git", "sparse-checkout", "set", ...["src", "lib", "javacc", "doc", "META-INF"].map(d => dir + "/" + d));
  run("git", "fetch", "--no-tags", "--depth=1", "--filter=blob:none", "upstream", revision);
  run("git", "checkout", "--detach", revision);
  if (run("git", "rev-parse", "HEAD") !== revision) throw new Error("Unexpected TLC source revision");
  // Upstream's distribution task also looks for optional test classes.
  // No upstream tests or samples go in this local build.
  for (const d of ["class", "test-class"]) mkdirSync(join(tmp, dir, d), { recursive: true });
  run("ant", "-noinput", "-f", dir + "/customBuild.xml", "-Dgit.revision=" + revision,
    "-Dgit.shortRevision=" + revision.slice(0, 7), "compile", "dist");
  return join(tmp, dir, "dist/tla2tools.jar");
}

function install() {
  const source = process.argv[2] === "--source";
  if (process.argv.length !== (source ? 3 : 2)) throw new Error("Usage: npm run tools:tlc [-- --source]");
  if (source && process.env.TLC_ARCHIVE) throw new Error("Choose either --source or TLC_ARCHIVE");
  if (existsSync(jar)) {
    if (source) throw new Error("Refusing to overwrite tools/tla2tools.jar. Skip installation if already built.");
    return check(jar);
  }
  mkdirSync(tools, { recursive: true });
  const tmp = mkdtempSync(join(tools, "tlc-"));
  try {
    if (source) {
      linkSync(build(tmp), jar);
      return revision;
    }
    const candidate = join(tmp, "download.jar");
    if (process.env.TLC_ARCHIVE) copyFileSync(process.env.TLC_ARCHIVE, candidate);
    else {
      const dl = spawnSync("curl", ["--fail", "--location", "--retry", "3", "--retry-all-errors",
        "--connect-timeout", "10", "--max-time", "90", "--retry-max-time", "45", "--silent", "--show-error",
        "--output", candidate, url], { stdio: "inherit" });
      if (dl.error || dl.status !== 0) throw new Error("TLC download failed. Check curl and your connection or set TLC_ARCHIVE to a local copy.");
    }
    const rev = check(candidate);
    linkSync(candidate, jar);
    return rev;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

try {
  console.log("TLA+ tools " + install() + " in tools/tla2tools.jar. Use Java 21 and gamma verify.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
