import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { RefinementError } from "@gamma/runtime";
import { openAtlas } from "./atlas.mjs";
import { histories } from "./histories.mjs";
import { apply, controls, edits } from "./key.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const gamma = join(here, "../../compiler/bin/gamma");
const id = "field-desk";
const cases = new Map(histories.map(h => [h.name, h]));
assert.equal(cases.size, histories.length);
const demo = process.argv[2];
assert.ok(!demo || cases.has(demo), "Use a history from histories.mjs");
const work = mkdtempSync(join(here, ".run-"));

function compile(stem) {
  const input = join(here, "packet", stem + ".gamma");
  const output = join(work, stem + ".ts");
  execFileSync(gamma, ["check", input]);
  execFileSync(gamma, ["build", input, output]);
  return import(pathToFileURL(output));
}

async function play(program, makeAtlas, h) {
  const folder = mkdtempSync(join(work, "case-"));
  const atlas = makeAtlas(join(folder, "atlas.sqlite"), h.plan);
  const open = () => program.createCensus({
    db: join(folder, "desk.sqlite"), externals: { Atlas: atlas.Atlas },
  });
  let client;
  let lost = 0;
  let recovered = 0;
  const read = () => program.censusViews.v1(client.get(id).state);
  try {
    client = open();
    client.create(id, h.args);
    const views = [read()];
    for (const step of h.script) {
      switch (step.action) {
        case "count": client.count(id, step.payload); break;
        case "stop": client.stop(id); break;
        case "reopen":
          await client.close();
          client = open();
          break;
        case "pump":
          try {
            const sweep = await client.runner.pump(id);
            recovered += sweep.abandonedRecovered;
          } catch (error) {
            if (error !== atlas.lost) throw error;
            lost++;
          }
          break;
        default: assert.fail("Unknown history step");
      }
      views.push(read());
    }
    // A failed adapter must really leave work for the new boot to reclaim.
    assert.equal(recovered, lost, h.name + " recovery count");
    assert.equal(lost, Number(["interruptBefore", "interruptAfter"].includes(h.plan.write)));
    return { views, calls: atlas.calls, rows: atlas.rows() };
  } finally {
    await client?.close();
    atlas.close();
    rmSync(folder, { recursive: true });
  }
}

// Check both boundaries where the field app can send an invalid number.
async function admission(program) {
  const client = program.createCensus({ db: ":memory:", externals: {} });
  const args = { survey: "Delta", species: "tern", gap: 1 };
  try {
    for (const gap of [-1, 100001]) {
      assert.throws(() => client.create(id, { ...args, gap }), RefinementError);
      assert.equal(client.get(id), null);
    }
    client.create(id, args);
    const count = birds => client.count(id, { observer: "Urs", species: args.species, birds });
    count(100000);
    const previous = client.get(id);
    for (const n of [-1, 100001]) {
      assert.throws(() => count(n), RefinementError);
      assert.deepEqual(client.get(id), previous);
    }
  } finally {
    await client.close();
  }
}

const field = (value, path) => path.split(".").reduce((obj, key) => obj[key], value);

async function exercise(program, makeAtlas, test) {
  const hits = [];
  for (const h of histories) {
    const actual = await play(program, makeAtlas, h);
    if (!test) assert.deepEqual(actual, h.expected, "baseline " + h.name);
    if (!isDeepStrictEqual(actual, h.expected)) hits.push(h.name);
    if (test?.example?.history === h.name) {
      const { path, before, after } = test.example;
      assert.notDeepEqual(before, after);
      assert.deepEqual(field(h.expected, path), before, test.id + " baseline " + path);
      assert.deepEqual(field(actual, path), after, test.id + " changed " + path);
      if (test.id === "recipient") {
        assert.deepEqual(actual.views, h.expected.views);
        assert.deepEqual(actual.calls, h.expected.calls);
      }
      if (test.id === "adapter") {
        assert.deepEqual(actual.rows, h.expected.rows);
        assert.deepEqual(actual.calls, h.expected.calls);
      }
    }
  }
  if (!test) return;
  if (test.kind === "changed") assert.ok(hits.includes(test.example.history), test.id);
  else {
    assert.equal(test.kind, "equivalent");
    assert.equal(test.affected.length, 0);
  }
  assert.deepEqual(hits.sort(), [...test.affected].sort(), test.id + " affected histories");
}

try {
  execFileSync(process.execPath, [join(here, "generate.mjs"), "--check"]);
  const baseline = await compile("baseline");
  if (demo) {
    const h = cases.get(demo);
    const actual = await play(baseline, openAtlas, h);
    assert.deepEqual(actual, h.expected);
    console.log(JSON.stringify({ history: h.name, ...actual }, null, 2));
  } else {
    await admission(baseline);
    await exercise(baseline, openAtlas);
    for (const edit of edits) {
      const program = await compile(edit.id);
      await admission(program);
      await exercise(program, openAtlas, edit);
    }
    const source = readFileSync(join(here, "atlas.mjs"), "utf8");
    for (const test of controls) {
      const file = join(work, test.id + ".mjs");
      writeFileSync(file, apply(source, test));
      const host = await import(pathToFileURL(file));
      await exercise(baseline, host.openAtlas, test);
    }
    const runs = (1 + edits.length + controls.length) * histories.length;
    console.log(`Passed ${runs} SQLite histories across ${1 + edits.length} builds and ${controls.length} host controls.`);
  }
} finally {
  rmSync(work, { recursive: true });
}
