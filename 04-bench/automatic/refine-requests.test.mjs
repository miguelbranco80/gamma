// node --test 04-bench/automatic/refine-requests.test.mjs
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { compile } from "../../compiler/bin/model/load.mjs";
import { createRunner, RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";

const compiler = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const solver = { skip: spawnSync("z3", ["--version"]).status === 0 ? false : "Z3 required" };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-ordered-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let id = 0;
  return text => {
    const path = join(dir, ++id + ".gamma");
    writeFileSync(path, text);
    execFileSync(compiler, ["check", path]);
    return path;
  };
}

function compare(left, right, proved, label, bothDefined) {
  for (const paths of [[left, right], [right, left]]) {
    const job = spawnSync(compiler, ["refine", ...paths, "--json"], { encoding: "utf8", timeout: 20000 });
    assert.ifError(job.error);
    assert.equal(job.status, proved ? 0 : 2, job.stdout + job.stderr);
    const r = JSON.parse(job.stdout);
    assert.equal(r.status, proved ? "proved" : "unverified");
    if (!label) continue;
    const proof = r.obligations.find(o => o.label === label && o.kind === "reaction");
    assert.equal(proof?.status, proved ? "proved" : "model", job.stdout);
    if (bothDefined !== undefined) assert.equal(proof.bothDefined, bothDefined, job.stdout);
  }
}

test("compare the anonymous gallery edits both ways and replay the whole consent gate", solver, async t => {
  const file = fixture(t), dir = resolve(import.meta.dirname, "../gallery");
  const packet = JSON.parse(execFileSync(process.execPath, [join(dir, "replay.mjs"), "packet"]));
  const outcomes = JSON.parse(readFileSync(join(dir, "observations.json")));
  const original = file(packet["baseline.gamma"]);
  const rewrites = new Set(["2a8554ee2425", "f23288035d44", "5bce99915ffb"]);
  const variants = [original];
  let count = 0, matches = 0;
  for (const [key, text] of Object.entries(packet)) {
    if (!/^[a-f0-9]{12}\.gamma$/.test(key)) continue;
    const id = key.slice(0, -6), candidate = file(text);
    const agrees = outcomes[id].length === 0;
    const gate = rewrites.has(id) || ["60afa7d2a35c", "afa77995ec09", "2dcfe4dc3bce",
      "536a5092f22b", "9c532e15c4eb"].includes(id);
    compare(original, candidate, agrees, gate && "Awaiting on Consent", gate && !agrees ? true : undefined);
    count++;
    if (agrees) matches++;
    if (rewrites.has(id)) variants.push(candidate);
  }
  assert.deepEqual([count, matches, variants.length], [20, 6, 4]);

  // The proof has to include valid state shapes unreachable through Suggest.
  // Compare the generated raw command and the separate protocol validation.
  const programs = await Promise.all(variants.map(async path => (await compile(compiler, path)).bindings.excerptMachine));
  const ctx = { speaker: "Lara", tape: "B", length: 24 };
  const seconds = [0, 1, Number.MAX_SAFE_INTEGER];
  const clips = seconds.flatMap(start => seconds.flatMap(stop => [false, true].map(named => ({ start, stop, named }))));
  let published = 0, rejected = 0;
  for (const saved of clips) for (const clip of clips) for (const who of ["Lara", "Ina"]) {
    const state = { tag: "Awaiting", value: saved }, event = { kind: "Consent", payload: { who, clip } };
    const ask = who === ctx.speaker && clip === saved;
    const all = programs.map(m => {
      m.protocol.state(1, state);
      m.protocol.event(event);
      const step = m.step(state, event, () => 17, 7, ctx);
      const validate = () => m.protocol.decision(1, step, ctx);
      if (ask && clip.stop < clip.start) assert.throws(validate, /Gallery.publish.seconds, expected Nat/);
      else validate();
      return step;
    });
    const [decision] = all;
    for (const other of all.slice(1)) assert.deepEqual(other, decision);
    assert.equal(decision.outboxCmds.length, Number(ask));
    if (!ask) continue;
    const { start, stop, named } = clip;
    assert.deepEqual(decision.outboxCmds[0].payload, {
      tape: "B", start, seconds: stop - start, byline: named ? "Lara" : "Anonymous",
    });
    if (stop < start) rejected++;
    else published++;
  }
  assert.deepEqual([published, rejected], [12, 6]);
});

const parcel = `module Parcel
version 1
type Label { owner: String, number: Nat, limit: Instant }
event { Release(Label) }
external Office {
  send file(label: Label, timeout: Duration, safe_until: Instant) -> Filed | Expired | TimedOut | UncertainCrash
  send ship(label: Label, timeout: Duration, safe_until: Instant) -> Sent | Expired | TimedOut | UncertainCrash
}
states v1 { Locked(Label) Sending terminal Done }
machine Parcel() uses Office {
  init(permit: Label) => enter Locked(permit)
  state Locked(saved) {
    on Office.file::{Filed | Expired | TimedOut | UncertainCrash} => stay Locked(saved)
    on Release(show) => {
      if show == saved {
        send Office.file(saved, timeout: 2s, safe_until: saved.limit)
        send Office.ship(saved, timeout: 3s, safe_until: saved.limit)
        enter Sending
      } else { stay Locked(saved) }
    }
  }
  state Sending {
    ignore Release
    on Office.file::{Filed | Expired | TimedOut | UncertainCrash} => stay Sending
    on Office.ship::{Sent | Expired | TimedOut | UncertainCrash} => enter Done
  }
}`;
const first = "send Office.file(saved, timeout: 2s, safe_until: saved.limit)";
const second = "send Office.ship(saved, timeout: 3s, safe_until: saved.limit)";
const both = first + "\n        " + second;
const release = "Locked on Release";

test("equal inputs license substitutions only inside the guard and preserve the full request sequence", solver, async t => {
  const file = fixture(t), base = file(parcel);
  const substitute = parcel.replace(both, both.replaceAll("saved", "show"));
  compare(base, file(substitute), true, release);
  const split = parcel.replace("if show == saved {",
    "if show.owner == saved.owner && show.number == saved.number && show.limit == saved.limit {");
  compare(base, file(split), true, release);

  const variants = [
    parcel.replace(both, second + "\n        " + first),
    parcel.replace(first, ""),
    parcel.replace(first, first + "\n        " + first),
    parcel.replace("3s", "4s"),
    parcel.replace("safe_until: saved.limit", "safe_until: now"),
    substitute.replace("show == saved", "show.owner == saved.owner"),
    parcel.replace("ship(saved,", "ship(saved with { owner: \"other\" },"),
    parcel.replace("if show == saved {", first + "\n      if show == saved {").replace(both, second),
  ];
  for (const text of variants) compare(base, file(text), false, release, true);

  // A command before the branch is part of *both* leaves. Moving it into
  // each leaf leaves the allocated attempts and request order unchanged.
  const before = variants.at(-1), repeated = parcel.replace("else { stay", "else { " + first + " stay");
  compare(file(before), file(repeated), true, release);
});

test("an eager argument may fail even when the resulting request would look unchanged", solver, t => {
  const file = fixture(t);
  const bad = parcel.replace("ship(saved,",
    "ship(saved with { number: (saved.number + 1) - 1 },");
  compare(file(parcel), file(bad), false, release, false);
});

test("a send argument with a refinement runs its assertion before the shared protocol check", solver, async t => {
  const file = fixture(t);
  const plain = parcel.replace("type Label", "type Account = String where self != \"\"\ntype Label")
    .replace("send ship(label: Label", "send ship(label: Account")
    .replace("Office.ship(saved,", "Office.ship(saved.owner,");
  const other = plain.replace("Office.ship(saved.owner,", "Office.ship(show.owner,");
  const guard = text => text.replace("show == saved", "show == saved && saved.owner != \"\"");
  compare(file(guard(plain)), file(guard(other)), true, release);
  const a = file(plain), b = file(other);
  compare(a, b, false, release, false);
  const value = { owner: "", number: 2, limit: 1000 };
  for (const path of [a, b]) {
    const { bindings: { parcelMachine: m } } = await compile(compiler, path);
    assert.throws(() => m.step({ tag: "Locked", value }, { kind: "Release", payload: value }, () => 1, 0, {}),
      /Refinement check failed for Account/);
  }
});

test("rebuilding a record preserves an enforced denial and its diagnostic on SQLite", solver, async t => {
  const file = fixture(t);
  const text = parcel.replace("event {", `type Approved = Label where self.number > 0
fn positive(item: Approved) -> Bool { true }
event {`) + `
contract {
  enforce gate on Office.ship(record) => positive(record)
}`;
  const a = file(text), b = file(text.replace("Office.ship(saved,",
    "Office.ship(Label { limit: show.limit, number: show.number, owner: show.owner },"));
  compare(a, b, true, release);
  const permit = { owner: "S", number: 0, limit: 500 }, messages = [];
  for (const path of [a, b]) {
    const { bindings: { parcelMachine: machine } } = await compile(compiler, path);
    const db = new SqliteGammaStore({ dbPath: ":memory:", nowMs: () => 0, bootId: "boot" });
    try {
      const r = createRunner(machine, db, { execSend: assert.fail, execEmit: assert.fail });
      r.create("one", { permit });
      assert.throws(() => r.dispatch("one", { kind: "Release", payload: permit, eventId: "one" }), error => {
        assert.ok(error instanceof RefinementError);
        assert.deepEqual(error.value, permit);
        messages.push(error.message);
        return true;
      });
      assert.equal(r.getState("one").state.tag, "Locked");
      assert.deepEqual(db.claimPendingOutbox("one", 0), []);
    } finally { db.close(); }
  }
  assert.equal(messages.length, 2);
  assert.equal(messages[0], messages[1]);
});
