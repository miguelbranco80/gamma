import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { exercise } from "./exercise.mjs";
import { histories } from "./histories.mjs";
import { hosts, sources, verify } from "./recipe.mjs";

verify();
const here = import.meta.dirname;
const gamma = join(here, "../../compiler/bin/gamma");
const crew = readFileSync(join(here, "crew.mjs"), "utf8");
const answers = readFileSync(join(here, "answers.tsv"), "utf8").trim().split("\n")
  .slice(1).map(line => line.split("\t"));
const ids = answers.map(([id]) => id);
assert.deepEqual([...ids].sort(), [...Object.keys(sources), ...Object.keys(hosts)].sort());
const target = process.argv[2];
assert(!target || ids.includes(target), "Pass an edit ID or original");

function inspect(history, actual) {
  const expected = {
    views: history.steps.map(step => step[3]),
    calls: history.calls,
    rows: history.rows,
    pending: [],
  };
  return Object.keys(expected).flatMap(key => {
    const left = expected[key], right = actual[key];
    if (isDeepStrictEqual(left, right)) return [];
    const i = Array.from({ length: Math.max(left.length, right.length) })
      .findIndex((_, index) => !isDeepStrictEqual(left[index], right[index]));
    return [{ history: history.name, field: key, position: i + 1, expected: left[i], actual: right[i] }];
  });
}

async function test(folder, id) {
  mkdirSync(folder);
  writeFileSync(join(folder, "input.gamma"), sources[id] ?? sources.original);
  const options = { cwd: folder, timeout: 30_000 };
  execFileSync(gamma, ["check", "input.gamma"], options);
  execFileSync(gamma, ["build", "input.gamma", "client.ts", "--local"], options);
  writeFileSync(join(folder, "crew.mjs"), hosts[id] ?? crew);
  const differences = [];
  for (const history of histories) {
    const path = join(folder, history.name);
    mkdirSync(path);
    differences.push(...inspect(history, await exercise(path, history)));
  }
  return differences;
}

const temp = mkdtempSync(join(here, ".run-"));
let count = 0;
try {
  for (const [id, kind, different] of answers) {
    if (target && id !== target) continue;
    const differences = await test(join(temp, id), id);
    const observed = [...new Set(differences.map(d => d.history))].join(",") || "-";
    console.log(id.padEnd(9), kind.padEnd(9), observed);
    if (observed !== different || target) console.log(differences);
    assert.equal(observed, different, "Unexpected history results for " + id);
    assert.equal(different === "-", ["baseline", "refactor"].includes(kind));
    count++;
  }
  console.log(count + " builds and " + count * histories.length + " histories matched expectations");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
