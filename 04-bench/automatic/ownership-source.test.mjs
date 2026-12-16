import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { invoke, stripped } from "./bare.mjs";
import { concurrent, direct, fabricated, gamma, inspect, stale, reissued } from "./ownership-cases.mjs";

test("an enforced key and a whole saved handle answer different questions", t => {
  for (const source of [direct, fabricated]) {
    const { releases, sites } = inspect(t, source);
    assert.deepEqual(releases[0].links, [{ field: "key", argument: "target", guarded: true }]);
    assert.deepEqual(releases[0].risks, []);
    const { continuity } = sites[0];
    if (source === direct) {
      assert.equal(continuity.status, "carried");
      assert.equal(continuity.sends.length, 2);
      assert.ok(continuity.sends.every(s => source.split("\n")[s.line - 1].includes("send Desk.finish") && s.slot === "saved"));
    } else {
      assert.equal(continuity.status, "open");
      assert.match(continuity.reason, /rebuilt/);
    }
  }
  const alias = direct.replace("external Desk", "fn pass(job: Lease) -> Lease { job }\nexternal Desk")
    .replace("close held", "let alias = pass(held) close alias");
  assert.equal(inspect(t, alias).sites[0].continuity.status, "carried");
});

test("the old answer can survive a stay on another lane, but entry cancels it", t => {
  const { releases } = inspect(t, stale);
  assert.deepEqual(releases.map(r => r.reply), ["Desk.finish.left::Done", "Desk.finish.right::Done"]);
  const [left, right] = releases.map(r => r.sites[0].continuity);
  assert.equal(left.status, "carried");
  assert.equal(right.status, "open");
  assert.match(right.reason, /stay/);
  assert.match(stale.split("\n")[right.line - 1], /held: replacement/);
  const safe = inspect(t, reissued);
  assert.deepEqual(safe.sites.map(s => s.continuity.status), ["carried", "carried"]);
  assert.equal(safe.sites[1].continuity.sends.length, 3);
  const overlap = inspect(t, concurrent, "unverified");
  assert.ok(overlap.report.diagnostics.some(d => d.code === "E0804"));
  assert.deepEqual(overlap.sites.map(s => s.continuity.status), ["open", "open"]);
});

test("a move can change the slot without constructing a new handle", t => {
  const source = `module Sorting
version 1
linear type Ticket { label: String }
external Rack {
  send readonly clear(label: String, timeout: Duration) -> Cleared closes Ticket | TimedOut
}
event { Switch }
states v1 {
  Busy { left: Ticket, right: Ticket }
  Final(Ticket)
  terminal Done
}
machine Sorting(first: String, second: String) uses Rack {
  init() => {
    send Rack.clear(first, timeout: 1s)
    enter Busy { left: Ticket { label: first }, right: Ticket { label: second } }
  }
  state Busy(s) {
    on Switch => stay Busy { left: s.right, right: s.left }
    on Rack.clear::TimedOut => { send Rack.clear(s.left.label, timeout: 1s) stay Busy(s) }
    on Rack.clear::Cleared => {
      close s.left
      send Rack.clear(s.right.label, timeout: 1s)
      enter Final(s.right)
    }
  }
  state Final(t) {
    ignore Switch
    on Rack.clear::TimedOut => { send Rack.clear(t.label, timeout: 1s) stay Final(t) }
    on Rack.clear::Cleared => { close t enter Done }
  }
}`;
  const { releases, sites } = inspect(t, source);
  // The reply can close the wrong ticket even though both tickets
  // were held at issue. The existing mismatch warning must survive.
  assert.ok(releases[0].risks.length);
  const moved = sites.find(s => s.state === "Busy").continuity;
  assert.equal(moved.status, "carried");
  assert.ok(moved.stays.some(s => s.from === "saved.right" && s.to === "saved.left"));
  assert.deepEqual([...new Set(moved.sends.map(s => s.slot))].sort(), ["saved.left", "saved.right"]);
});

test("the stripped scheduler and payout carry the original jobs through retries and optional slots", t => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-owned-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [folder, name, count] of [["exp1-scheduler", "scheduler", 4], ["exp2-payout", "payout", 6]]) {
    const save = key => {
      const path = join(dir, key + ".gamma");
      writeFileSync(path, stripped("04-bench/" + folder + "/" + key + ".gamma"));
      return path;
    };
    if (name === "payout") save("approval");
    const run = invoke(dir, gamma, ["verify", save(name), "--automatic", "--json"]);
    const releases = JSON.parse(run.stdout).requestSources.releases;
    assert.equal(releases.length, count);
    for (const r of releases) for (const s of r.sites) {
      assert.equal(s.continuity.status, "carried", r.reply);
      if (name === "payout") assert.ok(s.continuity.sends.every(x => x.slot.endsWith(".@Some")));
    }
  }
});
