import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { apply, key } from "./recipe.mjs";
import { choosing, examples, order, publishing } from "./examples.mjs";
import { openGallery, readGallery } from "./gallery.mjs";
import { connect } from "./host.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let bench = here;
while (basename(bench) !== "04-bench") {
  assert.notEqual(bench, dirname(bench), "Place this directory inside 04-bench");
  bench = dirname(bench);
}
const gamma = join(dirname(bench), "compiler", "bin", "gamma");
const baselineOnly = process.argv.includes("--baseline");
const input = file => readFileSync(join(here, file), "utf8");
const load = file => import(pathToFileURL(file).href);

if (!baselineOnly) {
  for (const line of input("SHA256SUMS").trim().split("\n")) {
    const [hash, file] = line.split("  ");
    assert.equal(createHash("sha256").update(input(file)).digest("hex"), hash, file);
  }
  execFileSync(process.execPath, [join(here, "recipe.mjs")]);
}
const scratch = mkdtempSync(join(here, ".replay-"));

async function build(id) {
  const src = join(here, "packet", id + ".gamma");
  const out = join(scratch, id + ".ts");
  execFileSync(gamma, ["check", src], { cwd: here });
  execFileSync(gamma, ["build", src, out, "--local"], { cwd: here });
  return load(out);
}

async function prepare() {
  const baseline = await build("baseline");
  const runs = [{ id: "baseline", app: baseline, connect, prediction: "same" }];
  if (!baselineOnly) {
    for (const entry of key) {
      assert.ok(examples.some(example => example.name === entry.witness), entry.id);
      if (entry.file === "host") {
        const file = join(scratch, entry.id + ".mjs");
        writeFileSync(file, apply(input("host.mjs"), entry));
        runs.push({ ...entry, app: baseline, connect: (await load(file)).connect });
      } else {
        runs.push({ ...entry, app: await build(entry.id), connect });
      }
    }
  }
  return runs;
}

async function exercise(run, example) {
  const folder = join(scratch, run.id + "-" + example.name);
  mkdirSync(folder);
  const galleryPath = join(folder, "gallery.sqlite");
  const gallery = openGallery(galleryPath, example.mode);
  const open = () => run.app.createExcerpt({
    db: join(folder, "app.sqlite"), externals: run.connect(gallery), exclusiveRecovery: true,
  });
  const id = "request";
  let client = open();
  const mismatches = [];
  function check(stage, expected, actual) {
    if (!isDeepStrictEqual(actual, expected)) mismatches.push({ stage, expected, actual });
  }
  function view(stage, status, link = "") {
    check(stage, { status, link }, run.app.excerptViews.v1(client.get(id).state));
  }
  async function reopen() {
    await client.close();
    client = open();
  }

  try {
    client.create(id, structuredClone(order));
    view("created", choosing);
    for (const [index, [name, body, expected]] of example.steps.entries()) {
      client[name](id, structuredClone(body));
      const label = (index + 1) + " " + name;
      view(label, expected);
      await reopen();
      view(label + " after restart", expected);
    }
    check("before delivery", [], readGallery(galleryPath));

    // An unanswered real send uses Gamma's own timeout. A recipient that
    // commits and then throws leaves a claim for a new boot to recover.
    let disconnected = false;
    const started = performance.now();
    let watchdog;
    try {
      await Promise.race([
        client.runner.pump(id),
        new Promise((_, reject) => {
          watchdog = setTimeout(() => reject(new Error("delivery stalled")), 15000);
        }),
      ]);
    } catch (error) {
      if (example.mode !== "disconnect" || error.message !== "connection lost after commit") throw error;
      disconnected = true;
    } finally {
      clearTimeout(watchdog);
    }
    check("lost reply", example.mode === "disconnect", disconnected);
    if (example.mode === "silent" && readGallery(galleryPath).length) {
      check("five-second wait", true, performance.now() - started >= 4950);
    }
    const publicLink = example.final === "Live" ? example.link : "";
    view("first sweep", example.mode === "disconnect" ? publishing : example.final, publicLink);
    await reopen();
    await client.runner.pump(id);
    view("after recovery", example.final, publicLink);
    await reopen();
    await client.runner.pump(id);
    view("after another sweep", example.final, publicLink);
  } finally {
    await client.close();
    gallery.close();
  }
  check("gallery records", example.row ? [[...example.row, example.link ?? null]] : [], readGallery(galleryPath));
  return mismatches;
}

try {
  const runs = await prepare();
  const results = Object.fromEntries(runs.map(run => [run.id, {}]));
  for (const example of examples) {
    // Independent databases let the unanswered calls reach their real deadlines concurrently.
    const batch = await Promise.allSettled(runs.map(run => exercise(run, example)));
    for (const [index, result] of batch.entries()) {
      if (result.status === "rejected") {
        throw new Error(runs[index].id + " " + example.name, { cause: result.reason });
      }
      if (result.value.length) results[runs[index].id][example.name] = result.value;
    }
  }
  let unexpected = 0;
  for (const { id, prediction, witness } of runs) {
    const differences = results[id];
    const failing = Object.keys(differences);
    const expected = prediction === "same" ? !failing.length : failing.includes(witness);
    if (!expected) unexpected++;
    console.log(id, failing.length ? "different at " + failing.join(", ") : "all observations agree",
      expected ? "" : "DISCREPANCY");
    if (!expected || process.argv.includes("--details")) {
      console.log(JSON.stringify(differences, null, 2));
    }
  }
  console.log(runs.length + " configurations × " + examples.length + " cases, " +
    unexpected + " prediction discrepancies");
  if (unexpected) process.exitCode = 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
