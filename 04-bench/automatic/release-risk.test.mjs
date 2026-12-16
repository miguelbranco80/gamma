import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { printReleaseRisks, releaseWitnesses } from "../../compiler/bin/model/release-witness.mjs";
import { SqliteGammaStore } from "../../runtime/src/index.ts";
import { invoke } from "./bare.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const text = `module Bins
version 1
linear type Bin { bin_id: String }
external Depot {
  send readonly clear(subject_id: String, timeout: Duration) -> Taken closes Bin | TimedOut
}
event { Rotate }
states v1 {
  Both { left: Bin, right: Bin }
  Last(Bin)
  terminal Done
}
machine Bins(first: String, second: String) uses Depot {
  init() => {
    let x = Bin { bin_id: first }
    let y = Bin { bin_id: second }
    send Depot.clear(x.bin_id, timeout: 1s)
    enter Both { left: x, right: y }
  }
  state Both(s) {
    on Rotate => stay Both(s)
    on Depot.clear::TimedOut => {
      send Depot.clear(s.left.bin_id, timeout: 1s)
      stay Both(s)
    }
    on Depot.clear::Taken => {
      let job = s.left
      close job
      send Depot.clear(s.right.bin_id, timeout: 1s)
      enter Last(s.right)
    }
  }
  state Last(b) {
    ignore Rotate
    on Depot.clear::TimedOut => {
      send Depot.clear(b.bin_id, timeout: 1s)
      stay Last(b)
    }
    on Depot.clear::Taken => { close b enter Done }
  }
}`;
const issue = "send Depot.clear(x.bin_id, timeout: 1s)";
const inspect = (t, source, status = "analyzed") => {
  const dir = mkdtempSync(join(tmpdir(), "gamma-bins-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "app.gamma");
  writeFileSync(file, source);
  const run = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, status, JSON.stringify(report.diagnostics));
  return { report, file, release: report.requestSources?.releases[0] };
};

// Only after obtaining the report and concrete sample, independently
// observe the exact job being closed by adding an ordinary emit to a copy.
async function observe(file, source, witness, expectedClose = true) {
  const [field] = source.match(/bin_id: (String|Int|Bool)/);
  const instrumented = source.replace("external Depot {", "external Depot { emit record(" + field + ")")
    .replace(/close (\w+)/g, "emit Depot.record($1.bin_id) close $1");
  writeFileSync(file, instrumented);
  const machine = (await compile(gamma, file)).bindings.binsMachine;
  const store = new SqliteGammaStore({ dbPath: ":memory:", bootId: "oracle", nowMs: () => 0 });
  try {
    store.createInstance(machine, "i", witness.trace[0].init);
    const claims = new Map();
    let last;
    for (const { event } of witness.trace.slice(1)) {
      for (const c of store.claimPendingOutbox("i", 0, machine.protocol.command)) claims.set(c.attemptId, c);
      const step = store.dispatchEvent(machine, "i", event);
      assert.ok(step.accepted && !step.duplicate);
      last = step;
    }
    if (!expectedClose) {
      assert.equal(last.state.tag, "Last");
      assert.deepEqual(last.emits, []);
      return;
    }
    assert.equal(last.state.tag, witness.nextState);
    assert.equal(last.emits[0].payload.binId, witness.closed);
    assert.equal(claims.get(witness.attemptId).payload.subjectId, witness.issued);
    assert.notEqual(witness.issued, witness.closed);
  } finally { store.close(); }
}

test("an alternative argument or handle field can explain the matching value", async t => {
  const extraField = text.replace("Bin { bin_id: String }", "Bin { bin_id: String, subject_id: String }")
    .replaceAll(/bin_id: (first|second) }/g, 'bin_id: $1, subject_id: "label" }');
  const extraArgument = text.replace("subject_id: String,", "subject_id: String, bin_id: String,")
    .replaceAll(", timeout: 1s", ', "other", timeout: 1s');
  const reenter = text.replace("on Rotate => stay Both(s)",
    "on Rotate => { send Depot.clear(s.right.bin_id, timeout: 1s) enter Both { left: s.right, right: s.left } }");
  for (const source of [text, extraField, extraArgument, reenter]) {
    const { report, release, file } = inspect(t, source);
    assert.deepEqual(release.links, [{ field: "bin_id", argument: "subject_id", guarded: false }]);
    assert.deepEqual(release.risks, []);
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(result.status, "not-applicable");
    assert.equal(result.tried, 0);
  }
});

test("the answering attempt can name another job on issue, retry, rotation or the second close", async t => {
  const wrong = text.replace("clear(x.bin_id", "clear(y.bin_id");
  const parallel = text.replace(issue, issue + "\n    " + issue.replace("x.", "y."));
  const rotated = text.replace("on Rotate => stay Both(s)", "on Rotate => stay Both { left: s.right, right: s.left }");
  const closeOther = text.replace("job = s.left", "job = s.right").replace("clear(s.right", "clear(s.left")
    .replace("Last(s.right)", "Last(s.left)");
  for (const [source, attempt, sent, closed, events] of [
    [wrong, 1, "second", "first", ["Taken"]],
    [wrong.replaceAll("String", "Int"), 1, "second", "first", ["Taken"]],
    [wrong.replaceAll("String", "Bool"), 1, "second", "first", ["Taken"]],
    [parallel, 2, "second", "first", ["Taken"]],
    [closeOther, 1, "first", "second", ["Taken"]],
    [rotated, 1, "first", "second", ["Rotate", "Taken"]],
    [text.replace("clear(s.left", "clear(s.right"), 2, "second", "first", ["TimedOut", "Taken"]],
    [text.replace("clear(s.right.bin_id", "clear(first"), 2, "first", "second", ["Taken", "Taken"]],
    [text.replace("clear(b.bin_id", "clear(first"), 3, "first", "second", ["Taken", "TimedOut", "Taken"]],
  ]) {
    const { file, report, release } = inspect(t, source, source === parallel ? "unverified" : "analyzed");
    if (source === parallel) assert.ok(report.diagnostics.some(d => d.code === "E0804"));
    assert.deepEqual(release.links, []);
    assert.equal(release.risks.length, 1);
    const [risk] = release.risks;
    const lines = source.split("\n");
    assert.match(lines[risk.sendLine - 1], /send Depot.clear/);
    assert.match(lines[risk.closeLine - 1], /close /);
    assert.equal(risk.payloadKey, "subjectId");
    assert.equal(risk.savedPath.at(-1), "binId");
    if (source === rotated) assert.match(lines[risk.viaStay - 1], /Rotate/);
    else assert.equal(risk.viaStay, null);
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(result.status, "sampled", JSON.stringify(result));
    assert.equal(result.witnesses.length, 1);
    const [w] = result.witnesses;
    assert.equal(w.attemptId, attempt);
    assert.deepEqual(w.trace.slice(1).map(t => t.event.kind.split("::").at(-1)), events);
    assert.equal(w.issued, w.trace[0].init[sent]);
    assert.equal(w.closed, w.trace[0].init[closed]);
    if (risk.state === "Both") assert.equal(w.next.issued, w.issued);
    await observe(file, source, w);
  }
  const keyed = inspect(t, wrong.replace("closes Bin", "closes Bin(bin_id: subject_id)"), "invalid");
  assert.ok(keyed.report.diagnostics.some(d => d.code === "E0211"));
});

test("a renamed argument can match only on the retry or only on the initial send", async t => {
  const single = `module Bins
version 1
linear type Bin { bin_id: String }
external Depot {
  send readonly clear(subject_id: String, label: String, timeout: Duration) -> Taken closes Bin | TimedOut
}
states v1 { Pending(Bin) terminal Done }
machine Bins(first: String, second: String) uses Depot {
  init() => {
    send Depot.clear(first, "blue", timeout: 1s)
    enter Pending(Bin { bin_id: first })
  }
  state Pending(b) {
    on Depot.clear::TimedOut => {
      send Depot.clear(b.bin_id, "blue", timeout: 1s)
      stay Pending(b)
    }
    on Depot.clear::Taken => { close b enter Done }
  }
}`;
  for (const [name, event, matching] of [["first", "init", "b.bin_id"], ["b.bin_id", "Depot.clear::TimedOut", "first"]]) {
    const source = single.replace("clear(" + name, "clear(second");
    const { file, report, release } = inspect(t, source);
    assert.deepEqual(release.links, []);
    assert.equal(release.risks.length, 1);
    const [risk] = release.risks;
    assert.equal(risk.sendEvent, event);
    assert.equal(risk.argument, "subject_id");
    assert.ok(source.split("\n")[risk.matchingSendLine - 1].includes("clear(" + matching));
    const [witness] = (await releaseWitnesses(gamma, file, report)).witnesses;
    await observe(file, source, witness);
  }
  const ambiguous = single.replace("clear(first", "clear(second").replace("clear(b.bin_id", "clear(second");
  const derived = single.replace(", label: String", "").replaceAll(', "blue"', "")
    .replace("clear(b.bin_id", "clear(first").replace("bin_id: first }", 'bin_id: first + "-bin" }');
  for (const source of [ambiguous, derived]) {
    const { release } = inspect(t, source);
    assert.deepEqual(release.links, []);
    assert.deepEqual(release.risks, []);
  }
});

test("one field shared by both jobs cannot hide another lost match", async t => {
  const source = text.replace("Bin { bin_id: String }", "Bin { bin_id: String, site: String }")
    .replaceAll(/bin_id: (first|second) }/g, 'bin_id: $1, site: "north" }')
    .replace("subject_id: String,", "subject_id: String, site: String,")
    .replaceAll(/clear\(([a-z.]+)\.bin_id, timeout: 1s/g, 'clear($1.bin_id, $1.site, timeout: 1s')
    .replace("clear(s.left", "clear(s.right");
  const { report, file, release } = inspect(t, source);
  assert.deepEqual(release.links, [{ field: "site", argument: "site", guarded: false }]);
  assert.equal(release.risks.length, 1);
  const [r] = release.risks;
  assert.equal(r.requestSource, "saved.right.binId");
  assert.equal(r.handleSource, "saved.left.binId");
  const result = await releaseWitnesses(gamma, file, report);
  assert.equal(result.witnesses.length, 1);
  const lines = [];
  const log = t.mock.method(console, "log", (...items) => lines.push(items.join(" ")));
  printReleaseRisks(report, result);
  log.mock.restore();
  assert.match(lines.join("\n"), /No identity key.*\n.*saved.right.binId.*saved.left.binId.*\n.*SQLite sample.*TimedOut.*Attempt 2/s);
});

test("different sources need not yield different values", async t => {
  const equivalent = text.replace("clear(x.bin_id", 'clear(x.bin_id + ""');
  const { file, report, release } = inspect(t, equivalent);
  assert.equal(release.risks.length, 1);
  const result = await releaseWitnesses(gamma, file, report);
  assert.equal(result.status, "uncovered");
  assert.deepEqual(result.witnesses, []);
  assert.equal(result.uncovered.length, 1);
  assert.match(result.uncovered[0].reason, /equal values/);
  assert.ok(result.tried > 0 && result.tried <= result.bounds.limit);
  const unavailable = await releaseWitnesses(gamma, file + ".missing", report);
  assert.equal(unavailable.status, "uncovered");
  assert.match(unavailable.uncovered[0].reason, /unavailable/);
});

const keep = "send Depot.clear(b.bin_id, timeout: 1s) stay Last(b)";
const conditional = body => text.replace("close b enter Done", body).replace("clear(s.right.bin_id", "clear(first");
const taken = conditional(`if first != second { close b enter Done } else { ${keep} }`);

test("branch order, local shadowing and computed handles use the actual closed value", async t => {
  for (const [source, suffix] of [
    [taken, ""],
    [conditional(`if first == second { ${keep} } else { close b enter Done }`), ""],
    [conditional(`let first = second if first == second { close b enter Done } else { ${keep} }`), ""],
    [conditional(`let first = second if first == second {
      let releases = Bin { bin_id: first + "-new" } close releases ${keep}
    } else { ${keep} }`), "-new"],
  ]) {
    const { file, report, release } = inspect(t, source);
    assert.equal(release.risks.length, 1);
    assert.equal(release.risks[0].savedPath, null);
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(readFileSync(file, "utf8"), source);
    assert.equal(result.status, "sampled", JSON.stringify(result));
    assert.equal(result.witnesses.length, 1);
    const [w] = result.witnesses;
    assert.equal(w.attemptId, 2);
    assert.equal(w.issued, w.trace[0].init.first);
    assert.equal(w.closed, w.trace[0].init.second + suffix);
    assert.match(source.split("\n")[w.closeLine - 1], /close /);
    await observe(file, source, w);
  }
});

test("a matched state and a mismatching saved ID do not prove a conditional close ran", async t => {
  const control = inspect(t, taken);
  const [w] = (await releaseWitnesses(gamma, control.file, control.report)).witnesses;
  for (const source of [
    conditional(`if first != first { close b enter Done } else { ${keep} }`),
    conditional(`if first == second { close b enter Done } else { ${keep} }`),
    conditional(`let first = second if first != second { close b enter Done } else { ${keep} }`),
  ]) {
    const { file, report, release } = inspect(t, source);
    // Even a plausible but stale projection must never supply a witness.
    release.risks[0].savedPath = ["binId"];
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(result.status, "uncovered");
    assert.deepEqual(result.witnesses, []);
    assert.equal(result.replays, 0);
    assert.match(result.uncovered[0].reason, /No sampled decision|equal values/);
    assert.ok(result.tried > 0 && result.tried <= result.bounds.limit);
    await observe(file, source, w, false);
  }
});

test("another close on the same or a different line cannot stand in for the proposed one", async t => {
  for (const source of [
    conditional("if first == second { close b enter Done } else { close b enter Done }"),
    conditional(`if first == second { close b enter Done } else {
      let fresh = Bin { bin_id: second + "-other" } close fresh ${keep}
    }`),
  ]) {
    const { file, report, release } = inspect(t, source);
    const [yes, no] = release.risks;
    assert.equal(release.risks.length, 2);
    assert.equal(yes.closeOrdinal, 1);
    assert.equal(no.closeOrdinal, yes.closeLine === no.closeLine ? 2 : 1);
    const result = await releaseWitnesses(gamma, file, report);
    assert.equal(result.status, "uncovered");
    assert.equal(result.uncovered.length, 1);
    assert.equal(result.uncovered[0].closeLine, yes.closeLine);
    assert.equal(result.uncovered[0].closeOrdinal, yes.closeOrdinal);
    const [w] = result.witnesses;
    assert.equal(result.witnesses.length, 1);
    assert.equal(w.closeLine, no.closeLine);
    assert.equal(w.closeOrdinal, no.closeOrdinal);
    assert.notEqual(w.trace[0].init.first, w.trace[0].init.second);
    assert.equal(w.closed, w.trace[0].init.second + (source.includes("fresh") ? "-other" : ""));
    await observe(file, source, w);
  }
});

test("each reachable close on one line has its own replay, even with a close on an earlier line", async t => {
  const source = conditional("if choose { close b enter Done } else { close b enter Done }")
    .replace("second: String)", "second: String, choose: Bool)");
  const { file, report, release } = inspect(t, source);
  assert.deepEqual(release.risks.map(r => r.closeOrdinal), [1, 2]);
  const result = await releaseWitnesses(gamma, file, report);
  assert.equal(result.status, "sampled", JSON.stringify(result));
  assert.equal(result.witnesses.length, 2);
  for (const w of result.witnesses) {
    assert.equal(w.closeOrdinal, w.trace[0].init.choose ? 1 : 2);
    assert.equal(w.closed, w.trace[0].init.second);
  }
  release.risks = [{ ...release.risks[0], closeOrdinal: 3 }];
  const stale = await releaseWitnesses(gamma, file, report);
  assert.deepEqual(stale.witnesses, []);
  assert.equal(stale.tried, 0);
  assert.match(stale.uncovered[0].reason, /location/);
});

test("a rejected SQLite exchange or a changed commit invalidates the observation", async t => {
  const rejected = inspect(t, taken + "\ncontract { enforce allowed on Depot.clear::Taken(n) => n == second }");
  const guarded = await releaseWitnesses(gamma, rejected.file, rejected.report);
  assert.ok(guarded.replays > 0);
  assert.equal(guarded.status, "uncovered");
  assert.deepEqual(guarded.witnesses, []);
  assert.match(guarded.uncovered[0].reason, /guard rejected/);
  const { file, report } = inspect(t, taken);
  const dispatch = SqliteGammaStore.prototype.dispatchEvent;
  t.mock.method(SqliteGammaStore.prototype, "dispatchEvent", function(machine, ...args) {
    const accepted = dispatch.call(this, machine, ...args);
    if (machine.step.toString().includes("$releases.push")) {
      this.db.exec("UPDATE envelopes SET next_attempt_id = next_attempt_id + 1");
    }
    return accepted;
  });
  const changed = await releaseWitnesses(gamma, file, report);
  assert.equal(changed.status, "uncovered");
  assert.deepEqual(changed.witnesses, []);
  assert.match(changed.uncovered[0].reason, /observer changed/);
});

test("the private observer never enters ordinary builds or the public interface", async t => {
  const { file } = inspect(t, taken);
  const ordinary = await compile(gamma, file);
  const pair = await compile(gamma, file, undefined, { observeReleases: true });
  assert.equal(pair.digest, ordinary.digest);
  assert.equal(ordinary.bindings.$releases, undefined);
  assert.doesNotMatch(ordinary.bindings.binsMachine.step.toString(), /\$releases/);
  assert.match(pair.observed.binsMachine.step.toString(), /\$releases\.push/);
  for (const args of [[], ["build"], ["review"]]) {
    const p = spawnSync(gamma, [...args, "--help"], { encoding: "utf8" });
    assert.equal(p.status, 0);
    assert.doesNotMatch(p.stdout + p.stderr, /__release-probe/);
  }
});

test("review distinguishes an executed close from an unreachable branch", t => {
  const check = source => {
    const { file } = inspect(t, source);
    const p = spawnSync(gamma, ["review", file], { encoding: "utf8", timeout: 90000 });
    assert.ifError(p.error);
    assert.equal(p.status, 0, p.stdout + p.stderr);
    assert.equal(readFileSync(file, "utf8"), source);
    return p.stdout;
  };
  assert.match(check(taken), /SQLite sample.*Attempt 2 sent "first-1".*Closed Bin.bin_id was "second-1"/);
  const missed = check(conditional(`if first != first { close b enter Done } else { ${keep} }`));
  assert.match(missed, /No sampled decision reached a comparable close/);
  assert.doesNotMatch(missed, /SQLite sample/);
});

test("the ordinary review shows the actual values even if the graph refuses concurrent calls", t => {
  const source = text.replace("enter Both { left: x", "send Depot.clear(y.bin_id, timeout: 1s) enter Both { left: x");
  const { file } = inspect(t, source, "unverified");
  const review = (...args) => {
    const p = spawnSync(gamma, ["review", file, ...args], { encoding: "utf8", timeout: 90000 });
    assert.ifError(p.error);
    assert.equal(p.status, 2, p.stdout + p.stderr);
    return p;
  };
  const run = review();
  assert.match(run.stdout, /E0804/);
  assert.match(run.stdout, /SQLite sample.*Attempt 2 sent "second-1".*Saved Bin.bin_id was "first-1"/);
  const result = review("--json");
  const r = JSON.parse(result.stdout);
  assert.equal(r.status, "unverified");
  assert.equal(r.evidence.releaseWitnesses.witnesses.length, 1);
  assert.equal(r.evidence.releaseWitnesses.witnesses[0].next.issued, "second-1");
});
