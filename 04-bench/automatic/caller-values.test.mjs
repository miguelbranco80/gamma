// The compiler gets both ordinary sources and no product requirements.
// Check each difference in SQLite, with a restart between review events.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteGammaStore } from "@gamma/runtime";
import { compare, defaults } from "../../compiler/bin/model/compare.mjs";
import { compile } from "../../compiler/bin/model/load.mjs";
import { variants } from "../auto-holdout/fresh/conference/variants.mjs";
import { variants as inventory } from "../auto-holdout/fresh/warehouse/variants.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function files(t, original, candidate) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-records-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return [original, candidate].map(({ source }, i) => {
    const path = join(dir, i + ".gamma");
    writeFileSync(path, source);
    return path;
  });
}

async function paper(file, trace) {
  const { bindings: { submissionMachine: machine, submissionViews: views } } = await compile(gamma, file);
  const answers = [];
  for (const [i, { atMs, event, init }] of trace.entries()) {
    const db = new SqliteGammaStore({ dbPath: file + ".db", bootId: "boot-" + i, nowMs: () => atMs });
    try {
      if (init) db.createInstance(machine, "one", init);
      else db.dispatchEvent(machine, "one", event);
      answers.push(views.v1(db.getState("one").state));
    } finally { db.close(); }
  }
  return answers;
}

test("every changed conference outcome has a replayable input, including the intended change", async t => {
  for (const v of variants) {
    const pair = files(t, variants[0], v);
    const r = await compare(gamma, pair, defaults, [], { enforced: true });
    assert.deepEqual(r.proven, []);
    if (v.group === "control") {
      assert.equal(r.status, "sampled", v.id + r.error);
      assert.deepEqual(r.uncovered.before, {});
      assert.deepEqual(r.uncovered.after, {});
      assert.deepEqual(new Set(r.explored.combinations.stops), new Set(["Withdrawn", "Poster", "Oral", "Declined"]));
      continue;
    }
    assert.equal(r.status, "changed", v.id + r.error);
    const { change: c } = r;
    assert.equal(c.replayed, true);
    const view = c.publicChange ?? c;
    assert.equal(view.path, "views.v1");
    const [a, b] = await Promise.all(pair.map(f => paper(f, c.trace)));
    assert.deepEqual(a.slice(0, -1), b.slice(0, -1));
    assert.deepEqual([a.at(-1), b.at(-1)], [view.before, view.after]);
    if (v.id === "overwrite-mark") {
      assert.ok(r.explored.combinations.tried > 0);
      assert.equal(c.trace.length, 4);
      assert.deepEqual(a.slice(0, 3), ["Submitted", "Under review", "Under review"]);
    }
    if (v.group === "change") {
      const people = c.trace.slice(1).map(t => t.event.payload);
      assert.equal(people.length, 2);
      assert.notEqual(people[0].reviewer, people[1].reviewer);
      assert.ok(people.every(p => p.score === 4 && p.expert));
      assert.deepEqual([view.before, view.after], ["Poster", "Oral"]);
    }
  }
});

test("the additional combinations obey the depth and total decision limits", async t => {
  const source = variants.find(v => v.id === "overwrite-mark");
  const p = files(t, variants[0], source);
  const limited = await compare(gamma, p, { depth: 2 }, ["all"]);
  assert.equal(limited.status, "unverified");
  assert.ok(limited.uncovered.bounds.includes("combinations.depth"));
  const complete = await compare(gamma, p);
  const limit = complete.explored.steps - 1;
  const cut = await compare(gamma, p, { limit });
  assert.equal(cut.status, "unverified");
  assert.equal(cut.explored.steps, limit);
  assert.ok(cut.uncovered.bounds.includes("combinations.limit"));
  const final = await compare(gamma, p, { limit: limit + 1 });
  assert.deepEqual(final.change, complete.change);
});

test("rearranging an equivalent scanner comparison has no observed change", async t => {
  for (const v of inventory.filter(v => v.group === "control")) {
    const result = await compare(gamma, files(t, inventory[0], v), defaults, [], { enforced: true });
    assert.equal(result.status, "sampled", v.id + result.error);
    assert.deepEqual(result.proven, []);
  }
});

test("the search stays within the field and record limits even for four numbers", async t => {
  const source = `module Pack
version 1
type Number = Int where self > 0
event { Pack { a: Number, b: Number, c: Number, d: Number } }
states v1 { Ready terminal Done terminal Small }
machine Pack() {
  init() => enter Ready
  state Ready {
    on Pack(x) => {
      if x.a > 3 && x.b > 8 && x.c > 13 && x.d > 18 { enter Done }
      else { enter Small }
    }
  }
}`;
  const p = files(t, { source }, { source });
  const r = await compare(gamma, p, defaults, ["all"]);
  assert.equal(r.status, "unverified");
  assert.ok(r.uncovered.bounds.includes("combinations.perEvent"));
  assert.ok(r.explored.combinations.tried <= 193);
  assert.ok(!r.change);
  const noRoom = r.explored.steps - r.explored.combinations.tried;
  const skipped = await compare(gamma, p, { limit: noRoom });
  assert.equal(skipped.status, "unverified");
  assert.deepEqual(skipped.uncovered.bounds, ["combinations.limit"]);
});
