import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { examples, histories, restart, timingInputs } from "./cases.mjs";
import { programs } from "./edits.mjs";
import { expected } from "./oracle.mjs";

const here = import.meta.dirname;
const gamma = fileURLToPath(new URL("../../compiler/bin/gamma", import.meta.url));
const source = readFileSync(join(here, "original.gamma"), "utf8");
const variants = programs(source);
const cases = [restart, ...examples, ...histories()].map(scenario => ({
  ...scenario,
  views: Array.from({ length: scenario.history.length + 1 },
    (_, i) => expected(scenario.slot, scenario.history.slice(0, i))),
}));

// Each changed program must exhibit the intended public result on a named example.
const changes = {
  m01: ["odd overlap", { status: "Short", drift: -1 }],
  m02: ["one second short", { status: "Open", closer: 7, drift: 0 }],
  m03: ["metadata correction", { status: "Open", feature: 7, first: 0, second: 0 }],
  m04: ["solo minimum fits", { status: "Long", second: 4, drift: 1 }],
  m06: ["tight second fade", { first: 4, second: 4 }],
  m07: ["one second short", { status: "Ready" }],
  m08: ["equal revision conflicts", { status: "Long", first: 0, second: 0, drift: 39 }],
  m09: ["stale feature", { status: "Ready", first: 5, second: 4 }],
  m11: ["tight first fade", { status: "Long", second: 4, drift: 2 }],
  m12: ["odd overlap", { first: 6, second: 3 }],
  m14: ["solo minimum", { status: "Ready", first: 6, second: 6, drift: 0 }],
  m16: ["replacement changes the outro", { status: "Long", first: 1, second: 5, drift: 3 }],
};

test("enumerated timings match hand-calculated answers", () => {
  for (const { name, answer, views } of cases) if (answer) {
    assert.deepEqual(views.at(-1), answer, name);
  }
});

function compile(dir, { id, source }) {
  const input = join(dir, id + ".gamma");
  const output = join(dir, id === "original" ? "generated.ts" : id + ".ts");
  writeFileSync(input, source);
  execFileSync(gamma, ["check", input]);
  execFileSync(gamma, ["build", input, output, "--local"]);
  return import(pathToFileURL(output));
}

function submit(desk, id, input) {
  if (input.publish) return desk.publish(id, input.publish);
  const { position, ...sheet } = input;
  if (position === "opener") return desk.setOpener(id, { sheet });
  if (position === "feature") return desk.setFeature(id, { sheet });
  if (position === "closer") return desk.setCloser(id, { sheet });
  throw new Error(`Unknown position ${position}`);
}

async function play(mod, db, traces, checkAll) {
  const open = () => mod.createMixDesk({ db, externals: {} });
  let desk = open();
  const differences = [];
  const answers = new Map();
  try {
    for (const { name, slot, history, views, reopenAfter = [] } of traces) {
      desk.create(name, { slot });
      const read = () => mod.mixDeskViews.v1(desk.get(name).state);
      for (let step = 0; step <= history.length; step++) {
        if (step) submit(desk, name, history[step - 1]);
        const actual = read();
        if (reopenAfter.includes(step)) {
          await desk.close();
          desk = open();
          assert.deepEqual(read(), actual, `${name} on reopen at ${step}`);
        }
        if (!isDeepStrictEqual(actual, views[step])) {
          if (checkAll) assert.deepEqual(actual, views[step], `${name} at ${step}`);
          differences.push(`${name}/${step}`);
        }
        if (step === history.length) answers.set(name, actual);
      }
    }
    return { differences, answers };
  } finally {
    await desk.close();
  }
}

async function boundaries(mod) {
  const desk = mod.createMixDesk({ db: ":memory:", externals: {} });
  try {
    for (const slot of [19, 3601]) {
      assert.throws(() => desk.create("bad", { slot }));
      assert.equal(desk.get("bad"), null);
    }
    desk.create("show", { slot: 60 });
    const before = desk.get("show");
    const valid = { revision: 1, seconds: 12, intro: 0, outro: 10 };
    for (const invalid of [
      { revision: 0 }, { revision: 1.5 }, { seconds: 11 }, { seconds: 1201 },
      { intro: -1 }, { outro: 11 }, { revision: Number.MAX_SAFE_INTEGER + 1 },
    ]) {
      assert.throws(() => desk.setOpener("show", { sheet: { ...valid, ...invalid } }));
      assert.deepEqual(desk.get("show"), before);
    }
    assert.throws(() => desk.publish("show", { opener: 0, feature: 0, closer: 0 }));
    assert.deepEqual(desk.get("show"), before);
  } finally {
    await desk.close();
  }
}

function runDesk(dir) {
  const cli = join(dir, "desk.mjs");
  copyFileSync(join(here, "desk.mjs"), cli);
  function replay(id) {
    const run = (...args) => JSON.parse(execFileSync(process.execPath,
      [cli, join(dir, "cli.sqlite"), id, ...args.map(String)], { encoding: "utf8" }));
    const scenario = cases[0];
    assert.deepEqual(run("new", scenario.slot), scenario.views[0]);
    for (const [i, input] of scenario.history.entries()) {
      const { position, revision, seconds, intro, outro, publish } = input;
      const actual = publish ? run("publish", publish.opener, publish.feature, publish.closer)
        : run(position, revision, seconds, intro, outro);
      assert.deepEqual(actual, scenario.views[i + 1], `CLI step ${i + 1}`);
    }
    assert.deepEqual(run("show"), scenario.answer);
  }
  replay("evening");
  // A routing error in a disposable host copy must surface at the first feature.
  const host = readFileSync(cli, "utf8");
  writeFileSync(cli, host.replace('feature: "setFeature"', 'feature: "setOpener"'));
  assert.throws(() => replay("afternoon"), { name: "AssertionError", message: /^CLI step 4/ });
}

test("public SQLite views across independent edits", async t => {
  assert.equal(new Set(variants.map(p => p.source)).size, 17);
  assert.deepEqual(variants.map(p => p.id), ["original",
    ...Array.from({ length: 16 }, (_, i) => "m" + String(i + 1).padStart(2, "0"))]);
  const counts = {};
  for (const { kind } of variants) counts[kind] = (counts[kind] ?? 0) + 1;
  assert.deepEqual(counts, { original: 1, control: 4, policy: 4, fault: 8 });

  const dir = mkdtempSync(join(here, ".trial-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signatures = new Set();
  for (const program of variants) {
    const { id, kind } = program;
    await t.test(kind === "original" ? id : `${id} ${kind}`, async () => {
      const mod = await compile(dir, program);
      const checkAll = kind === "original" || kind === "control";
      const disk = await play(mod, join(dir, id + ".sqlite"), cases.slice(0, 1), checkAll);
      const memory = await play(mod, ":memory:", cases.slice(1), checkAll);
      if (kind === "original") {
        await boundaries(mod);
        runDesk(dir);
      }
      if (["original", "m10", "m13"].includes(id)) {
        for (const { slot, draft, history } of timingInputs()) {
          assert.deepEqual(mod.mix(draft, slot), expected(slot, history));
        }
      }
      if (checkAll) return;
      const [name, changed] = changes[id];
      const { answer } = examples.find(e => e.name === name);
      assert.notDeepEqual(memory.answers.get(name), answer, name);
      assert.deepEqual(memory.answers.get(name), { ...answer, ...changed }, name);
      signatures.add([...disk.differences, ...memory.differences].join("\n"));
    });
  }
  assert.equal(signatures.size, 12, "each change must affect a distinct set of observations");
});
