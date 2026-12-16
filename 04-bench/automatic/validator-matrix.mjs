// Enumerate a whole finite domain with independent acceptance functions.
// Each predicate explicitly excludes all integers outside [-8, 8].
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compile } from "../../compiler/bin/model/load.mjs";
import { validatorEvidence } from "../../compiler/bin/model/validator-evidence.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");
const source = body => `module Box
version 1
fn accepted(n: Int) -> Bool { n >= -8 && n <= 8 && (@BODY) }
type Score = Int where accepted(self)
event { Grade(Score) }
external Svc { send readonly read(timeout: Duration) -> Found(Score) | TimedOut }
states v1 { Waiting terminal Done }
machine Box uses Svc {
  init() => { send Svc.read(timeout: 1s) enter Waiting }
  state Waiting {
    defer Grade
    on Svc.read::{Found | TimedOut} => enter Done
  }
}`.replace("@BODY", body);

const formulas=[
 ['n > 2',n=>n>2],['n >= 3',n=>n>=3],
 ['n >= 0',n=>n>=0],['n / 3 >= 0',n=>BigInt(n)/3n>=0n],
 ['3 / n >= 0',n=>n!==0 && 3n/BigInt(n)>=0n],
 ['n == 0 || 3 / n >= 0', n=>n===0 || 3n/BigInt(n)>=0n],
 ['n + 9007199254740990 >= 1',n=>BigInt(n)+9007199254740990n<=9007199254740991n],
 ['n == 7 || 4 / (n - 7) < 0',n=>n===7 || 4n/BigInt(n-7)<0n],
 ['if n > 2 { false } else { n >= -2 }',n=>n>=-2 && n<=2],
 ['true',()=>true],['false',()=>false],
 ['n * n <= 16',n=>n*n<=16],
];

const dir = mkdtempSync(join(tmpdir(), "gamma-accept-"));
try {
  const all = [];
  for (const [i, [body, oracle]] of formulas.entries()) {
    const file = join(dir, "finite-" + i + ".gamma");
    writeFileSync(file, source(body));
    const { bindings } = await compile(gamma, file);
    const accepted = [];
    for (const n of [Number.MIN_SAFE_INTEGER, ...Array.from({length:23}, (_,i) => i-11), Number.MAX_SAFE_INTEGER]) {
      const truth = n >= -8 && n <= 8 && oracle(n);
      let yes = false;
      try {
        bindings.boxMachine.protocol.event({kind:"Grade", payload:n});
        yes = true;
      } catch (e) { assert.ok(["ArithmeticError", "RefinementError"].includes(e.name)); }
      assert.equal(yes, truth, "Score " + n + " with " + body);
      if (yes) accepted.push(n);
    }
    all.push({ file, accepted });
  }
  const totals = {};
  let checked = 0;
  for (const a of all) for (const b of all) {
    if (a === b) continue;
    const pair = [a.file, b.file];
    const p = spawnSync(gamma, ["compat", ...pair, "--json"], { encoding:"utf8", timeout:10000 });
    assert.equal(p.status, 2, p.stderr);
    const compatibility = JSON.parse(p.stdout);
    const report = await validatorEvidence(gamma, pair, { compatibility });
    const common = a.accepted.filter(x => b.accepted.includes(x));
    const lost = a.accepted.filter(x => !b.accepted.includes(x));
    const added = b.accepted.filter(x => !a.accepted.includes(x));
    const want = !a.accepted.length ? "unverified" : lost.length ? "loss" : added.length ? "extended" : "equal";
    assert.equal(report.status, want, JSON.stringify({ pair, common, lost, added, report }));
    for (const [key, set] of Object.entries({ common, lost, added })) {
      const answer = report.checks[0].answers[key];
      assert.equal(answer, set.length ? "sat" : "unsat");
      if (set.length) assert.ok(set.includes(report.checks[0][key].value));
    }
    totals[want] = (totals[want] ?? 0) + 1;
    checked++;
  }
  assert.deepEqual(totals, { equal:2, extended:29, loss:90, unverified:11 });
  assert.equal(checked, 132);
  console.log({ checked, totals });
} finally { rmSync(dir, { recursive:true, force:true }); }
