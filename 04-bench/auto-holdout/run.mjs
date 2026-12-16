import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { subjects, corpusHash, digest } from "./subjects.mjs";
import { replay } from "./oracle.mjs";

const gamma = resolve(process.env.GAMMA || fileURLToPath(new URL("../../compiler/bin/gamma", import.meta.url)));
const fixture = filename => readFileSync(new URL(filename, import.meta.url), "utf8");
const mode = process.argv[2] ?? "baseline";
assert(["freeze", "baseline", "probe"].includes(mode), "run.mjs [freeze | baseline | probe]");

function invoke(cwd, ...args) {
  const result = spawnSync(gamma, args, { cwd, encoding: "utf8", timeout: 60000, maxBuffer: 8 << 20 });
  if (result.error) throw result.error;
  const { status, signal, stdout, stderr } = result;
  return { args, status, signal, stdout, stderr };
}

async function isolated({ source, previous }, pair, evaluate) {
  const cwd = mkdtempSync(join(tmpdir(), "gamma-"));
  try {
    writeFileSync(join(cwd, "app.gamma"), source);
    if (pair) writeFileSync(join(cwd, "previous.gamma"), previous);
    const expected = pair ? ["app.gamma", "previous.gamma"] : ["app.gamma"];
    assert.deepEqual(readdirSync(cwd).sort(), expected);
    return await evaluate(cwd);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function baseline(row) {
  const check = await isolated(row, false, dir => invoke(dir, "check", "app.gamma"));
  const verify = await isolated(row, false, dir => invoke(dir, "verify", "app.gamma", "--json"));
  const compat = await isolated(row, true, dir => invoke(dir, "compat", "previous.gamma", "app.gamma", "--json"));
  for (const result of [check, verify, compat]) assert([0, 1].includes(result.status), JSON.stringify(result));
  for (const result of [verify, compat]) assert(Array.isArray(JSON.parse(result.stdout).diagnostics));
  if (row.group === "static") {
    assert.equal(check.status, 1);
    assert((check.stdout + check.stderr).includes(row.expected));
    return { check, verify, compat, trials: [] };
  }
  assert.equal(check.status, 0, check.stderr);
  const trials = await isolated(row, false, async dir => {
    const generated = invoke(dir, "build", "app.gamma", "client.ts", "--runtime-import", import.meta.resolve("@gamma/runtime"));
    assert.equal(generated.status, 0, generated.stderr);
    const mod = await import(pathToFileURL(join(dir, "client.ts")));
    return replay(row.app, mod, dir);
  });

  // The adapter fault runs against identical source bytes. Keep it out of the
  // source score. It must still fail for the unmodified room application.
  const honest = trials.filter(t => t.schedule !== "adapter-swap");
  if (row.expected === null) assert(honest.every(t => t.issue === null), row.id);
  else assert(honest.some(t => t.issue === row.expected), row.id);
  if (row.group === "stuck") assert(honest.some(t => t.issue === "stranded" && t.wake.kind === "Blocked"));
  if (row.group === "environment") {
    assert.equal(trials.find(t => t.schedule === "lost-append").facts.ledger.length, 2);
    assert.equal(trials.find(t => t.schedule === "lost-dedup").issue, null);
  }
  if (row.id === "reserve/unchanged") assert.equal(trials.find(t => t.schedule === "adapter-swap").issue, "customer");
  return { check, verify, compat, trials };
}

async function probe(row) {
  // Record verbatim. Exit status alone cannot tell unsupported inputs,
  // coverage limits, behavior changes and genuine failures apart.
  const automatic = await isolated(row, false, dir => invoke(dir, "verify", "app.gamma", "--automatic", "--json"));
  const compare = await isolated(row, true, dir => invoke(dir, "compare", "previous.gamma", "app.gamma", "--json"));
  return { automatic, compare };
}

const suite = {
  sources: subjects.length,
  applications: new Set(subjects.map(s => s.app)).size,
  groups: Object.fromEntries(Object.entries(Object.groupBy(subjects, s => s.group)).map(([name, rows]) => [name, rows.length])),
  corpusSHA256: corpusHash,
  oracleSHA256: digest(fixture("./oracle.mjs")),
  harnessSHA256: digest(fixture("./run.mjs")),
};
if (mode !== "freeze") {
  const frozen = JSON.parse(fixture("./freeze.json"));
  for (const key of Object.keys(suite)) assert.deepEqual(suite[key], frozen[key], key + " changed");
}
const results = [];
for (const row of subjects) {
  const observations = mode === "probe" ? await probe(row) : await baseline(row);
  const { id, group, expected, source, previous } = row;
  results.push({ id, group, expected, sourceSHA256: digest(source), previousSHA256: digest(previous), ...observations });
}
if (mode !== "probe") {
  const trials = results.flatMap(x => x.trials);
  suite.runnableSources = results.filter(x => x.trials.length).length;
  suite.schedules = trials.length;
  suite.adapterFaultSchedules = trials.filter(t => t.schedule === "adapter-swap").length;
  suite.tracesSHA256 = digest(JSON.stringify(results.map(r => r.trials)));
}
console.log(JSON.stringify(mode === "freeze" ? suite : { suite, results }, null, 2));
