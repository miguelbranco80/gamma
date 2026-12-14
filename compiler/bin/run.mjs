// Trusted local control channel. The caller authenticates each scope before
// forwarding commands. Only the generated service can admit or resume work.
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const [compiler, task, ...args] = process.argv.slice(2);
const runtime = new URL("../../runtime/src/index.ts", import.meta.url).href;

async function compile(dir, name, source) {
  const dest = join(dir, name + ".ts");
  const result = spawnSync(compiler, ["build", source, dest, "--runtime-import", runtime], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Compilation failed");
  return import(pathToFileURL(dest).href);
}

async function program(options) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-run-"));
  try {
    const { gammaEntry } = await compile(dir, "entry", task);
    if (!gammaEntry) throw new Error("gamma run needs a task with a key and a public view. For an explicit machine use gamma build with --local and the generated client. See gamma new --machine pickup.");
    if (gammaEntry.writer !== !!options.writer) {
      throw new Error(gammaEntry.writer ? "This task needs --writer" : "This task has no local Writer");
    }
    const writer = options.writer && (await compile(dir, "writer", options.writer)).default;
    if (options.writer && writer?.machine?.local?.role !== "writer") throw new Error("Expected a local Writer machine");
    return { ...gammaEntry, writer };
  } finally {
    // Both modules are loaded. Even a subsequent SIGKILL leaves no generated source.
    rmSync(dir, { recursive: true, force: true });
  }
}

function fields(input, ...keys) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== keys.length + 1 || !keys.every(k => Object.hasOwn(input, k))) {
    throw new TypeError("Unexpected or missing command fields");
  }
}

function handle(service, manual, input) {
  const { op, scope, id, view } = input ?? {};
  if (manual && (op === "step" || op === "flush")) {
    fields(input);
    return op === "step" ? service.step() : service.flush();
  }
  switch (op) {
    case "submit":
      fields(input, "scope", "id", "args");
      return { id: service.for(scope).submit(id, input.args).id };
    case "status":
      fields(input, "scope", "id", "view");
      if (typeof view !== "string") throw new TypeError("Expected a named view");
      return service.for(scope).resume(id).status(view);
    case "cancel":
      fields(input, "scope", "id");
      return service.for(scope).resume(id).cancel();
    default:
      throw new TypeError("Unknown command");
  }
}

async function send(message) {
  if (!process.stdout.write(JSON.stringify(message) + "\n")) await once(process.stdout, "drain");
}

async function serve(service, views, manual) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  let stopping;
  const stop = () => {
    lines.close();
    stopping ??= service.close();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    if (!manual) service.start();
    // Install the iterator before announcing readiness, including for piped input.
    const stream = lines[Symbol.asyncIterator]();
    await send({ ready: true, views });
    for await (const line of stream) {
      if (stopping) break;
      try {
        const value = await handle(service, manual, JSON.parse(line));
        await send({ ok: true, value });
      } catch (err) {
        if (stopping) break;
        await send({ ok: false, error: err?.name || "Error", message: String(err?.message || err) });
      }
    }
  } finally {
    stop();
    await stopping;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function main() {
  const { values } = parseArgs({ args, options: {
    writer: { type: "string" }, db: { type: "string" }, adapters: { type: "string" }, manual: { type: "boolean" },
  } });
  if (!values.db || !values.adapters) throw new TypeError("gamma run requires --db and --adapters");
  const { open, views, writer } = await program(values);
  const { createAdapters } = await import(pathToFileURL(values.adapters).href);
  if (typeof createAdapters !== "function") throw new TypeError("Adapter module must export createAdapters");
  const adapters = await createAdapters({ db: values.db });
  try {
    const { externals, verify, onTrace, onError, pollMs } = adapters;
    const service = open({ db: values.db, externals, verify, writer, onTrace, onError, pollMs });
    await serve(service, views, values.manual);
  } finally {
    await adapters?.close?.();
  }
}

main().catch(error => {
  console.error("gamma run:", error.message);
  process.exitCode = 1;
});
