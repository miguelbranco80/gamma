// Read the same edit through several lenses. Never pass an answer, brief,
// ID or owner rule to the compiler. Only the scorer imports the labels.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { format } from "node:util";
import { sources, verify } from "./recipe.mjs";

const here = import.meta.dirname;
const file = name => readFileSync(name, "utf8");
const json = name => JSON.parse(file(name));
const write = (name, text) => writeFileSync(name, text, { flag: "wx" });
const save = (name, value) => write(name, JSON.stringify(value, null, 2) + "\n");
const hash = value => createHash("sha256").update(value).digest("hex");
const owner = file(join(here, "OWNER.md"));
const digest = hash(file(join(here, "SHA256SUMS")));
const names = Object.keys(sources).sort();
const candidates = names.filter(id => id !== "original");
const modes = ["single", "pair", "recover"];
const views = ["source", "brief", "decisions", "full", "pair"];
const bin = resolve(process.env.GAMMA_ROOT ?? join(here, "../.."), "compiler/bin");
const exits = { analyzed: 0, preserved: 0, invalid: 1, changed: 1, incompatible: 1,
  review: 1, failed: 1, unverified: 2 };
const instructions = view => (view === "pair" ?
  `Read OWNER.md and 22 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer, and do not try to guess how many are faulty. Each file compares a reference implementation before.gamma, which meets the brief, to a candidate app.gamma. Judge app.gamma. A difference by itself doesn’t say which requirement, if any, was broken.` :
  `Read OWNER.md and 22 independent candidates. Classify each against the owner's stated behavior. Some may be identical. Use the same judgment on identical evidence. Do not use another candidate as a reference answer, and do not try to guess how many are faulty. No reference implementation is provided.`) + `

Evaluate Gamma's choices about notices, moves, requests, replies, retries, and displayed results. Assume serials are stable, callers deliver the described inputs, and the runtime preserves deferred events in arrival order and reports a worker interruption on a claimed write as UncertainCrash. Assume the crew keeps one order per serial and notice, answers lookups truthfully and eventually replies. Judge the behavior of this program under those assumptions. You do not need to prove the external service works.

Choose "violates" if you can identify a specific departure from the brief, including a deliberate change of requirement. Choose "meets" when the evidence supports the described implementation behavior. Choose "unknown" when important evidence is missing or ambiguous. A successful check alone does not establish the requirements. For each candidate give one short reason naming a decisive fact or gap. Please don't include colons or semicolons in the prose.
`;

function stdout(printReview, r) {
  const log = console.log;
  let text = "";
  try {
    console.log = (...args) => { text += format(...args) + "\n"; };
    printReview(r, "audit");
  } finally { console.log = log; }
  return text;
}

// When reading an existing capture, check the transcript against the
// report, the input against the frozen recipe and each invocation's exit.
async function run(root, collect) {
  const load = name => import(pathToFileURL(join(bin, "model", name + ".mjs")));
  const { brief } = await load("brief");
  const { decisions, decisionLines } = await load("decisions");
  const { printReview } = await load("review-text");
  const results = {};
  if (collect) mkdirSync(root);
  for (const mode of modes) {
    const pair = mode === "pair", single = mode === "single";
    const rows = results[mode] = [];
    if (collect) mkdirSync(join(root, mode));
    for (const id of pair ? candidates : names) {
      const cwd = join(root, mode, id);
      const path = name => join(cwd, name);
      const check = (name, text) => {
        if (collect) write(path(name), text);
        else assert.equal(file(path(name)), text, path(name));
      };
      const files = pair ? ["before.gamma", "app.gamma"] : ["app.gamma"];
      const args = ["review", ...files, ...mode === "recover" ? ["--recover"] : [], "--out", "audit"];
      if (collect) mkdirSync(cwd);
      if (pair) check("before.gamma", sources.original);
      check("app.gamma", sources[id]);
      let child;
      if (collect) {
        child = spawnSync(join(bin, "gamma"), args, {
          cwd, timeout: 300000, encoding: "utf8", maxBuffer: 48 << 20
        });
        assert.ifError(child.error);
        assert.equal(child.signal, null);
        write(path("full.txt"), child.stdout);
        write(path("stderr.txt"), child.stderr);
      }
      const raw = file(path("audit/report.json"));
      const r = JSON.parse(raw), e = r.evidence;
      assert.deepEqual(r.files, files);
      assert.ok(Object.hasOwn(exits, r.status));
      assert.equal(file(path("full.txt")), stdout(printReview, r), path("full.txt"));
      const text = brief(r);
      check("brief.txt", text + "\n");
      if (single) check("decisions.txt", decisions(r) + "\n");
      const row = { id, args, exit: exits[r.status], status: r.status, hash: hash(raw),
        replayed: e.search?.change?.replayed, change: e.sourceReplay?.status, proof: e.proof?.status,
        recover: e.recovery?.status, brief: text.split("\n").length,
        view: single ? decisionLines(r).length : undefined };
      if (collect) {
        assert.equal(child.status, row.exit);
        save(path("run.json"), row);
        console.log(mode, id, row.status);
      } else assert.deepEqual(json(path("run.json")), JSON.parse(JSON.stringify(row)));
      rows.push(row);
    }
    if (collect) save(join(root, mode, "score.json"), rows);
    else assert.deepEqual(json(join(root, mode, "score.json")), JSON.parse(JSON.stringify(rows)));
  }
  return results;
}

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
  for (const mode of modes) {
    facts[mode] = Object.fromEntries(results[mode].map(row => [
      row.id, [row.status, row.proof ?? null, row.replayed ?? null, row.recover ?? null]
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
  for (const {id, replayed} of results.pair) {
    if (!replayed) continue;
    const report = json(join(root, "pair", id, "audit/report.json"));
    traces[id] = report.evidence.search.change.trace;
  }
  return { digest, facts, traces, packets };
}

function labels() {
  const rows = file(join(here, "answers.tsv")).trimEnd().split("\n").slice(1)
    .map(line => line.split("\t")).filter(([, kind]) => !["host", "baseline"].includes(kind));
  const answer = Object.fromEntries(rows.map(([id, kind]) => [id, kind]));
  assert.deepEqual(Object.keys(answer).sort(), candidates);
  return answer;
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
  const expected = id => key[id] === "refactor" ? "meets" : "violates";
  for (const mode of modes) {
    const rows = facts[mode], counts = {};
    assert.deepEqual(Object.keys(rows).sort(), mode === "pair" ? candidates : names);
    for (const [id, [status, proof, replayed, recovery]] of Object.entries(rows)) {
      assert.ok(Object.hasOwn(exits, status));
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

verify();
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
