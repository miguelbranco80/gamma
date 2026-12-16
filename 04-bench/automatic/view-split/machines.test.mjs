// Challenge the private structural plan independently of the ordinary-build
// digest and SQLite controls in replay.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const gamma = resolve(import.meta.dirname, "../../../compiler/target/release/gamma");

function plan(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-state-pairs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const a = join(dir, "a.gamma"), b = join(dir, "b.gamma");
  return (before, after) => {
    writeFileSync(a, before);
    writeFileSync(b, after);
    const p = spawnSync(gamma, ["__projected-plan", a, b], {
      encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(p.error);
    if (p.status === 0) return JSON.parse(p.stdout);
    assert.equal(p.status, 2, p.stderr);
    assert.match(p.stderr, /^(Unequal projected programs|Too many state pairs)\s*$/);
    return { error: p.stderr.trim() };
  };
}

function machine(prefix, edges, labels, wrong = -1) {
  const names = labels.map((_, i) => prefix + i);
  return `module Venue
version 1
event { A B Leave }
states v1 { ${names.join(" ")} terminal Done(String) }
machine Venue() {
  init() => enter ${names[0]}
${names.map((name, i) => `  state ${name} {
    on A => enter ${names[edges[2 * i]]}
    on B => enter ${names[edges[2 * i + 1]]}
    on Leave => enter Done("${i === wrong ? "alternate" : "end"}")
  }`).join("\n")}
}
view v1 -> String {
${names.map((name, i) => `  ${name} => "${labels[i]}"`).join("\n")}
  Done(ignored) => "over"
}`;
}

// The two machines have six possible pairs of nonterminal states. If
// their views differ, a shortest distinguishing prefix visits no pair
// twice and has at most five steps. Leave always returns the same result.
function answers(edges, labels) {
  let trace = "";
  for (let word = 0; word < 32; word++) {
    let state = 0;
    trace += labels[state];
    for (let bit = 0; bit < 5; bit++) {
      state = edges[2 * state + ((word >> bit) & 1)];
      trace += labels[state];
    }
  }
  return trace;
}

test("the structural plan agrees with every distinguishing input on small machines", t => {
  const compare = plan(t), first = [1, 1, 0, 1];
  let count = 0, proved = 0;
  for (const [x, y] of [["LR", "LRR"], ["XX", "XXX"]]) {
    const a = machine("X", first, [...x]);
    const baseline = answers(first, x);
    for (let n = 0; n < 3 ** 6; n++) {
      const next = Array.from({ length: 6 }, (_, i) => Math.floor(n / 3 ** i) % 3);
      const visited = new Set([0]);
      for (const state of visited) visited.add(next[2 * state]).add(next[2 * state + 1]);
      if (visited.size !== 3) continue;
      const result = compare(a, machine("Y", next, [...y]));
      assert.equal(!result.error, baseline === answers(next, y), x + "/" + y + " " + next.join(","));
      count++;
      if (!result.error) proved++;
    }
  }
  assert.deepEqual({ count, proved }, { count: 864, proved: 444 });
});

test("loops can need many partners and hitting the limit leaves no proof", t => {
  const compare = plan(t);
  const ring = (prefix, n, wrong) => machine(prefix,
    Array.from({ length: n }, (_, i) => [(i + 1) % n, i]).flat(), Array(n).fill("waiting"), wrong);
  assert.equal(compare(ring("X", 10), ring("Y", 11)).pairs.length, 110);
  assert.equal(compare(ring("X", 10), ring("Y", 11, 10)).error, "Unequal projected programs");
  assert.equal(compare(ring("X", 13), ring("Y", 11)).error, "Too many state pairs");
});
