// Optional offline check after npm run build:compiler, with Node 24 and Z3.
// node 04-bench/automatic/refine-structured-matrix.mjs
// Enumerate the complete value domain in the generated program. The solver
// gets only the two source files, never these answers or test values.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual as same } from "node:util";
import { compile } from "../../compiler/bin/model/load.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/target/release/gamma");
const source = body => `module Switch
version 1
type Level = Nat where self <= 2
type Pair { level: Level, active: Bool }
type Policy { top: Pair, budget: Level, backup: Option<Result<Pair, Bool>> }
fn echo(v: Level) -> Level { v }
fn select(input: Option<Result<Pair, Bool>>, p: Policy) -> Option<Result<Pair, Bool>> {
  ${body}
}
event { Set(Option<Result<Pair, Bool>>) }
states v1 { Ready terminal Done(Option<Result<Pair, Bool>>) }
machine Switch(policy: Policy) {
  init() => enter Ready
  state Ready { on Set(item) => enter Done(select(item, policy)) }
}`;

const baseline = `match input {
    None => p.backup
    Some(ans) => match ans {
      Err(reason) => if reason { None } else { Some(Err(reason)) }
      Ok(record) => if record == p.top || record.level < p.budget { input } else { p.backup }
    }
  }`;
const rewrite = `let backup = p.backup
  match input {
    Some(raw) => match raw {
      Ok(q) => if (q.active != p.top.active || q.level != p.top.level) && p.budget <= q.level {
        backup
      } else { Some(Ok(q)) }
      Err(e) => if !e { Some(Err(false)) } else { None }
    }
    None => backup
  }`;

const variants = [rewrite];
function vary(before, ...after) {
  assert.equal(rewrite.split(before).length, 2);
  variants.push(...after.map(value => rewrite.replace(before, value)));
}
vary("None => backup", "None => None", "None => input", "None => Some(Err(false))",
  "None => Some(Ok(p.top))", "None => p.backup");
vary("Some(Ok(q))", "input", "Some(raw)", "Some(Ok(p.top))", "p.backup", "None", "Some(Err(false))",
  "Some(Ok(q with { active: !q.active }))", "Some(Ok(q with { level: q.level + 1 }))",
  "Some(Ok(q with { level: q.level + 0 }))", "Some(Ok(q with { level: echo(q.level - 1) }))",
  "Some(Ok(q with { level: echo(q.level) }))");
vary("Some(Err(false))", "Some(Err(true))", "input", "Some(Err(e))", "None", "backup", "Some(Ok(p.top))");
vary("!e", "true", "false", "e", "!e && p.budget > 0", "!e || p.budget < 0");
vary("q.active != p.top.active || q.level != p.top.level", "q.level != p.top.level",
  "q.active != p.top.active", "q.active != p.top.active && q.level != p.top.level",
  "q != p.top", "!(p.top == q)");
vary("p.budget <= q.level", "p.budget < q.level", "p.budget >= q.level", "q.level >= p.budget",
  "q.level - p.budget >= 0", "echo(q.level) >= p.budget", "9 / q.level == p.budget",
  "p.budget <= q.level && (q.level == 0 || 9 / q.level >= 3)");
vary("let backup = p.backup", "let backup = p.backup let ignored = echo(p.budget + 1)",
  "let ignored = 1 / p.budget let backup = p.backup", "let backup = p.backup let backup = backup",
  "let backup = p.backup let unused = echo(p.budget)");
assert.equal(new Set([baseline, ...variants]).size, 45);

const levels = [0, 1, 2], flags = [false, true];
const rows = levels.flatMap(level => flags.map(active => ({ level, active })));
const some = value => ({ tag: "Some", value }), none = { tag: "None" };
const values = [none, ...flags.map(value => some({ tag: "Err", value })),
  ...rows.map(value => some({ tag: "Ok", value }))];

// Absence falls back. An error flag clears the result only when set.
// Accept a matching pair or a level strictly below the budget.
function expected({ top, budget, backup }, input) {
  if (input.tag === "None") return backup;
  if (input.value.tag === "Err") return input.value.value ? none : input;
  const row = input.value.value;
  return same(row, top) || row.level < budget ? input : backup;
}

async function differences(file, body) {
  writeFileSync(file, source(body));
  const { bindings: { switchMachine: m } } = await compile(gamma, file);
  let changed = 0, failures = 0;
  for (const top of rows) for (const budget of levels) for (const backup of values) {
    const policy = { top, budget, backup }, args = { policy };
    m.protocol.arguments(args);
    const ctx = m.extractContext(args);
    const { nextState } = m.init(args, assert.fail, 0, ctx);
    assert.deepEqual(nextState, { tag: "Ready" });
    for (const payload of values) {
      const event = { kind: "Set", payload };
      m.protocol.event(event);
      try {
        const outcome = m.step(nextState, event, assert.fail, 0, ctx).nextState;
        m.protocol.state(1, outcome);
        if (!same(outcome, { tag: "Done", value: expected(policy, payload) })) changed++;
      } catch (e) {
        assert.ok(["RefinementError", "ArithmeticError", "ProtocolError"].includes(e.name), e);
        failures++;
      }
    }
  }
  return { changed, failures };
}

const dir = mkdtempSync(join(tmpdir(), "gamma-structured-"));
try {
  const a = join(dir, "before.gamma"), b = join(dir, "after.gamma");
  assert.deepEqual(await differences(a, baseline), { changed: 0, failures: 0 });
  const stats = { pairs: variants.length, inputsPerPair: rows.length * levels.length * values.length ** 2,
    equal: 0, different: 0, withFailure: 0 };
  for (const body of variants) {
    const { changed, failures } = await differences(b, body);
    const equal = changed + failures === 0;
    stats[equal ? "equal" : "different"]++;
    if (failures) stats.withFailure++;
    for (const files of [[a, b], [b, a]]) {
      const r = spawnSync(gamma, ["refine", ...files, "--json"], { encoding: "utf8", timeout: 20_000 });
      assert.ifError(r.error);
      const report = JSON.parse(r.stdout);
      assert.equal(r.status, { proved: 0, changed: 1, unverified: 2 }[report.status]);
      assert.equal(report.status === "proved", equal, body);
      assert.deepEqual(report.obligations.map(o => [o.label, o.status]),
        [["select", equal ? "proved" : "model"]], body);
    }
  }
  assert.deepEqual(stats, { pairs: 44, inputsPerPair: 1458, equal: 17, different: 27, withFailure: 5 });
  console.log(JSON.stringify(stats));
} finally { rmSync(dir, { recursive: true, force: true }); }
