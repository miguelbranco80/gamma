// Black-box test driver. The child owns the compiler, runtime, and adapters.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";

export const gamma = join(import.meta.dirname, "../../compiler/bin/gamma");

export async function startProcess(db: string, {
  task = "payout.gamma", adapters = "adapters.ts", manual = true, env = {},
}: { task?: string; adapters?: string; manual?: boolean; env?: Record<string, string> } = {}) {
  const child = spawn(gamma, ["run", task, "--db", db, "--writer", "writer.gamma", "--adapters", adapters,
    ...(manual ? ["--manual"] : [])], {
    cwd: import.meta.dirname, env: { ...process.env, ...env }, stdio: "pipe",
  });
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let diagnostics = "";
  child.stderr.on("data", chunk => { diagnostics += String(chunk); });
  child.stdin.on("error", err => { diagnostics += String(err); });
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    child.once("close", (code, signal) => resolve([code, signal]));
    child.once("error", reject);
  });
  async function read() {
    const line = await output.next();
    if (line.done) {
      await exited;
      throw new Error("Worker exited " + diagnostics);
    }
    return JSON.parse(line.value) as Record<string, unknown>;
  }
  function write(value: object | string) {
    child.stdin.write((typeof value === "string" ? value : JSON.stringify(value)) + "\n");
  }
  async function raw(value: object | string) {
    write(value);
    return read();
  }
  try {
    assert.deepEqual(await read(), { ready: true, views: ["v1", "v2"] });
  } catch (e) {
    child.kill("SIGKILL");
    throw e;
  }
  return {
    write, raw,
    async call(value: object) {
      const result = await raw(value);
      assert.equal(result.ok, true, JSON.stringify(result));
      return result.value;
    },
    async close(signal?: NodeJS.Signals) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (signal) child.kill(signal);
      else child.stdin.end();
      const [code, actual] = await exited;
      if (signal === "SIGKILL") assert.equal(actual, signal, diagnostics);
      else assert.equal(code, 0, diagnostics);
    },
  };
}
