import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { retainedValues } from "../../compiler/bin/model/validator-history.mjs";
import { validatorEvidence } from "../../compiler/bin/model/validator-evidence.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const machine = `module Quiz
version 1
fn allowed(n: Int) -> Bool { n >= 0 }
type Score = Int where allowed(self)
event { Begin Grade(Score) }
external Svc { send readonly read(timeout: Duration) -> Found(Score) | TimedOut }
states v1 { Before Fetching terminal Done }
machine Quiz uses Svc {
  init() => enter Before
  state Before {
    ignore Grade
    on Begin => { send Svc.read(timeout: 2s) enter Fetching }
  }
  state Fetching {
    ignore Begin
    defer Grade
    on Svc.read::{Found | TimedOut} => enter Done
  }
}`;

function releases(t, source = machine, next = "n > 0") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-history-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const files = ["old", "candidate"].map(n => join(dir, n + ".gamma"));
  writeFileSync(files[0], source);
  writeFileSync(files[1], source.replace("version 1", "version 2").replace("n >= 0", next)
    .replace("machine Quiz", `states v2 { Before Fetching terminal Done }
migrate v1 -> v2 { Before => Before Fetching => Fetching Done => Done }
machine Quiz`));
  async function inspect() {
    const p = spawnSync(gamma, ["compat", ...files, "--json"], { encoding:"utf8", timeout:10000 });
    assert.equal(p.status, 2, p.stderr + p.stdout);
    const validators = await validatorEvidence(gamma, files, { compatibility:JSON.parse(p.stdout) });
    return { validators, h:await retainedValues(gamma, files, validators) };
  }
  return { files, inspect };
}

test("find the old queue and pending read after Begin, with the solver's actual zero", async t => {
  const { files, inspect } = releases(t);
  const { h, validators } = await inspect();
  assert.equal(h.status, "changed", JSON.stringify(h));
  assert.deepEqual(h.witnesses.map(w => w.phase), ["deferred", "reply"]);
  const [caller, answer] = h.witnesses;
  for (const w of h.witnesses) {
    assert.equal(w.value, 0);
    assert.equal(w.state, "Fetching");
    assert.deepEqual(w.prefix[1], { atMs:0, event:{ kind:"Begin" } });
    assert.equal(w.after.error, "RefinementError");
    assert.equal(w.replayed, true);
  }
  assert.deepEqual(caller.prefix[2].event, { kind:"Grade", payload:0 });
  assert.equal(answer.request.kind, "Svc.read");
  assert.equal(answer.request.status, "Pending");
  assert.deepEqual(answer.suffix[0].replies, [{ tag:"Found", value:0 }]);
  validators.digests[0] = "stale";
  assert.equal((await retainedValues(gamma, files, validators)).status, "unverified");
});

test("an old reply guard, unreachable branch or two pending calls can withhold a history", async t => {
  const only = machine.replace("defer Grade", "ignore Grade");
  const guarded = only + "\ncontract { enforce positive on Svc.read::Found(n) => n > 0 }";
  const unreachable = only.replace("on Begin => {", "on Begin => if true { enter Done } else {");
  const two = only.replace("send Svc.read(timeout: 2s)", "send Svc.read(timeout: 2s) send Svc.read(timeout: 2s)");
  for (const code of [guarded, unreachable, two]) {
    const { h, validators } = await releases(t, code).inspect();
    assert.equal(validators.status, "loss");
    assert.equal(h.status, "unreplayed", JSON.stringify(h));
    assert.deepEqual(h.witnesses, []);
  }
});

test("old ignored inputs do not substitute for old handled caller events", async t => {
  const ordinary = machine.replace("defer Grade", "on Grade(n) => stay Fetching");
  const { h } = await releases(t, ordinary).inspect();
  const caller = h.witnesses.find(w => w.phase === "caller");
  assert.equal(caller.state, "Fetching");
  assert.deepEqual(caller.suffix[0].event, { kind:"Grade", payload:0 });
  const equal = await releases(t, machine, "n > -1").inspect();
  assert.equal(equal.validators.status, "equal");
  assert.equal(equal.h, undefined);
});
