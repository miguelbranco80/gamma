import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireThat } from "./load.mjs";

export function check(out, name, cfg) {
  const jar = resolve(process.env.TLC_JAR ?? fileURLToPath(new URL("../../../tools/tla2tools.jar", import.meta.url)));
  requireThat(existsSync(jar), "TLC unavailable. Set TLC_JAR to a local tla2tools.jar");
  writeFileSync(join(out, name + ".cfg"), cfg);
  const run = spawnSync("java", [
    "-XX:+UseParallelGC", "-Xmx512m", "-cp", jar, "tlc2.TLC", "-workers", "1",
    "-fp", "0", "-seed", "1", "-cleanup", "-config", name + ".cfg", "Pair.tla",
  ], { cwd: out, encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 });
  const log = (run.stdout ?? "") + (run.stderr ?? "");
  writeFileSync(join(out, name + ".log"), log);
  if (run.error) throw run.error;
  const states = Number([...log.matchAll(/([\d,]+) distinct states found/g)].at(-1)?.[1].replaceAll(",", "") ?? 0);
  const trace = [];
  for (const block of log.split(/^State \d+: /m).slice(1)) {
    const field = key => new RegExp("/\\\\ " + key + " = <<([\\s\\S]*?)>>").exec(block)?.[1];
    const list = key => JSON.parse("[" + field(key) + "]");
    if (field("last") == null) continue;
    const [event, caller, answer, at] = list("last");
    if (event === "Start") continue;
    // TLC prints functions over 1..N as sequences. Only these numeric
    // fields may be nested. The event record above contains text.
    const numbers = key => {
      const raw = new RegExp("/\\\\ " + key + " = (<<[<>0-9,\\s]+>>)").exec(block)?.[1];
      requireThat(raw, "Missing " + key + " in TLC trace");
      return JSON.parse(raw.replaceAll("<<", "[").replaceAll(">>", "]"));
    };
    const workers = numbers("worker"), waiting = numbers("waiting"), active = numbers("active");
    requireThat([1, 2].includes(workers.length) && waiting.length === workers.length &&
      active.length === workers.length && workers.every(Number.isSafeInteger), "Bad stores in TLC trace");
    const stores = workers.map((worker, k) => ({ worker, active: active[k], waiting: waiting[k] }));
    trace.push({ event, caller, answer, at, pc: list("pc"), ...(stores.length === 1 ? stores[0] : { stores }) });
  }
  const success = run.status === 0 && log.includes("Model checking completed. No error has been found.") &&
    /0 states left on queue/.test(log) && !log.includes("Error:") && states > 0;
  if (success) return { states };
  if (run.status !== 0 && states > 0 && trace.length) {
    const invariant = /Error: Invariant (\w+) is violated/.exec(log)?.[1];
    if (invariant && cfg.split("\n").includes("INVARIANT " + invariant)) return { states, trace, violated: invariant };
    if (cfg.match(/^PROPERTY .+$/gm)?.join() === "PROPERTY Completes" &&
        /Error: Temporal (?:properties were|property Completes was) violated\./.test(log)) {
      return { states, trace, violated: "Completes", loop: /Back to state (\d+)/.exec(log)?.[1] ?? "stutter" };
    }
  }
  throw new Error("TLC did not establish a verdict for " + name + ".\n" + log.slice(-1400));
}
