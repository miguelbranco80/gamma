// Read the same edit through several lenses. Never pass an answer, brief,
// ID or owner rule to the compiler. Only the scorer imports the labels.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture, exits, modes } from "./review-capture.mjs";

const file = name => readFileSync(name, "utf8");
const json = name => JSON.parse(file(name));
const write = (name, text) => writeFileSync(name, text, { flag: "wx" });
const hash = value => createHash("sha256").update(value).digest("hex");

export async function readingTrial({ sources, owner, digest, instructions, labels }) {
  const names = Object.keys(sources).sort();
  const candidates = names.filter(id => id !== "original");
  const views = ["source", "brief", "decisions", "full", "pair"];
  const run = (root, collect) => capture(sources, root, collect);

  function packet(root, view, make) {
    const out = join(root, "reader-" + view);
    if (make) mkdirSync(out);
    const check = (name, text) => {
      const path = join(out, name + ".txt");
      if (make) write(path, text);
      else assert.equal(file(path), text, path);
    };
    const task = instructions(view);
    if (make) {
      write(join(out, "TASK.md"), task);
      write(join(out, "OWNER.md"), owner);
    } else {
      assert.equal(file(join(out, "TASK.md")), task);
      assert.equal(file(join(out, "OWNER.md")), owner);
    }
    const texts = {};
    for (const id of candidates) {
      const text = view === "source" ? sources[id] : view === "pair" ?
        file(join(root, "pair", id, "brief.txt")) : file(join(root, "single", id, view + ".txt"));
      check(id, text);
      texts[id] = text;
    }
    return texts;
  }

  function identity(texts) {
    const same = new Map();
    for (const id of candidates) {
      const key = hash(texts[id]);
      if (!same.has(key)) same.set(key, []);
      same.get(key).push(id);
    }
    return [...same.values()];
  }

  function measure(results, root, selected, make) {
    const facts = {};
    // A change can have a replay from the ordinary search or from a
    // solver-proposed input sequence run on the two built programs.
    const replay = row => row.replayed ?? (row.change === "changed" ? "source" : null);
    for (const mode of modes) {
      facts[mode] = Object.fromEntries(results[mode].map(row => [
        row.id, [row.status, row.proof ?? null, mode === "pair" ? replay(row) : row.replayed ?? null, row.recover ?? null]
      ]));
    }
    const packets = {};
    for (const view of selected) {
      assert.ok(views.includes(view));
      const texts = packet(root, view, make);
      packets[view] = {
        task: hash(instructions(view)), sha256: hash(JSON.stringify(texts)),
        lines: Object.values(texts).map(s => s.trimEnd().split("\n").length),
        groups: identity(texts),
      };
    }
    const traces = {};
    for (const row of results.pair) {
      const {id} = row;
      if (!replay(row)) continue;
      const { evidence } = json(join(root, "pair", id, "audit/report.json"));
      traces[id] = replay(row) === "source" ? evidence.sourceReplay.change.inputs : evidence.search.change.trace;
    }
    return { digest, facts, traces, packets };
  }

  function partition(groups, expected) {
    assert.deepEqual(groups.flat().sort(), expected);
    for (const group of groups) assert.ok(group.length);
  }

  function votes(root, view, n) {
    const values = json(join(root, "reader-" + view, "votes" + n + ".json"));
    assert.deepEqual(Object.keys(values).sort(), candidates);
    return candidates.map(id => [id, values[id].vote, values[id].reason]);
  }

  function score({ revision, digest: input, facts, traces, packets, judgments }) {
    assert.equal(input, digest);
    assert.match(revision, /^[0-9a-f]{7,40}$/);
    console.log("Compiler", revision, "·", candidates.length, "edits");
    const key = labels();
    assert.deepEqual(Object.keys(key).sort(), candidates);
    assert.ok(Object.values(key).every(x => ["mistake","refactor","policy"].includes(x)));
    const expected = id => key[id] === "refactor" ? "meets" : "violates";
    for (const mode of modes) {
      const rows = facts[mode], counts = {};
      assert.deepEqual(Object.keys(rows).sort(), mode === "pair" ? candidates : names);
      for (const [id, [status, proof, replayed, recovery]] of Object.entries(rows)) {
        assert.ok(Object.hasOwn(exits, status));
        assert.ok([true, false, null, "source"].includes(replayed));
        if (replayed === "source") assert.equal(status, "changed");
        if (status === "preserved") assert.equal(proof, "proved");
        const tag = [mode === "pair" && key[id], status, replayed && "replayed", recovery]
          .filter(Boolean).join(" ");
        counts[tag] = (counts[tag] ?? 0) + 1;
      }
      console.log(mode, counts);
    }
    assert.deepEqual(Object.keys(traces).sort(), candidates.filter(id => facts.pair[id][2]));
    for (const trace of Object.values(traces)) assert.ok(trace.length && trace[0].init);
    assert.deepEqual(Object.keys(judgments), Object.keys(packets));
    for (const [view, info] of Object.entries(packets)) {
      assert.ok(views.includes(view));
      const { task, sha256, lines, groups } = info;
      partition(groups, candidates);
      assert.equal(task, hash(instructions(view)));
      assert.match(sha256, /^[0-9a-f]{64}$/);
      assert.equal(lines.length, candidates.length);
      assert.ok(lines.every(n => Number.isSafeInteger(n) && n > 0));
      if (view === "source") {
        const texts = Object.fromEntries(candidates.map(id => [id, sources[id]]));
        assert.equal(sha256, hash(JSON.stringify(texts)));
        assert.deepEqual(groups, identity(texts));
      }
      const mixed = groups.filter(ids => new Set(ids.map(expected)).size > 1).flat().length;
      console.log(view, { distinct: groups.length, mixed, lines: lines.reduce((a,b) => a+b) });
      assert.equal(judgments[view].length, 2);
      for (const reader of judgments[view]) {
        assert.deepEqual(reader.map(([id]) => id), candidates);
        const byId = new Map(), scores = { mistake: 0, policy: 0, refactor: 0, unknown: 0, wrong: [] };
        for (const [id, verdict, reason] of reader) {
          assert.ok(["meets", "violates", "unknown"].includes(verdict));
          assert.equal(typeof reason, "string");
          assert.ok(reason.trim());
          byId.set(id, verdict);
          if (verdict === "unknown") scores.unknown++;
          else if (verdict === expected(id)) scores[key[id]]++;
          else scores.wrong.push(id);
        }
        for (const ids of groups) assert.equal(new Set(ids.map(id => byId.get(id))).size, 1);
        console.log(" ", scores);
      }
    }
  }

  const [, , command, root, revision, out, ...selection] = process.argv;
  if (command === "score") score(json(root));
  else if (command === "collect") await run(root, true);
  else if (command === "prepare") {
    measure(await run(root, false), root, revision ? [revision] : views, true);
  } else if (command === "freeze") {
    const selected = selection.length ? selection : views;
    const archive = { revision, ...measure(await run(root, false), root, selected, false),
      judgments: Object.fromEntries(selected.map(view =>
        [view, [votes(root, view, 1), votes(root, view, 2)]])) };
    score(archive);
    // Keep each vote on one line so two readers can be compared directly.
    const compact = (value, indent = "") => {
      if (!value || typeof value !== "object" ||
        Array.isArray(value) && value.every(item => !item || typeof item !== "object"))
        return JSON.stringify(value);
      const list = Array.isArray(value), next = indent + "  ";
      const entries = Object.entries(value).map(([key, item]) =>
        next + (list ? "" : JSON.stringify(key) + ": ") + compact(item, next));
      return (list ? "[" : "{") + "\n" + entries.join(",\n") + "\n" + indent + (list ? "]" : "}");
    };
    write(out, compact(archive) + "\n");
  } else if (command === "compare") {
    const { revision: id, judgments, ...frozen } = json(revision);
    assert.deepEqual(measure(await run(root, false), root, Object.keys(frozen.packets), false), frozen);
    console.log("Compiler findings, texts and instructions match", id);
  } else throw new Error("Expected collect, prepare, freeze, compare or score");
}
