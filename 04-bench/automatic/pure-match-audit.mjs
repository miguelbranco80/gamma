// Optional finite audit. With Node 24 and Z3 on PATH, run from the root
//   npm run build:compiler
//   node 04-bench/automatic/pure-match-audit.mjs
//
// For each fresh SQLite decision, ask whether the symbolic formula can
// disagree with its actual result or its fault. Check that every tested
// input is admitted before asking for a disagreement. Leave inactive
// payloads unconstrained. This grid exercises a small subset of pure
// expressions and primitive domains. It does not model time or delivery.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ArithmeticError, RefinementError, SqliteGammaStore } from "../../runtime/src/index.ts";
import { compile } from "../../compiler/bin/model/load.mjs";
import { inductionPlan } from "../../compiler/bin/model/induction.mjs";

const gamma = resolve(import.meta.dirname,"../../compiler/bin/gamma");
const maximum = Number.MAX_SAFE_INTEGER;
const values = [-maximum,-maximum+1,-313,-7,-1,0,1,3,7,313,maximum-1,maximum];
const optional = [{tag:"None"}, ...values.map(value => ({tag:"Some",value}))];
const literal = x => x < 0 ? "(- " + (-x) + ")" : String(x);
const source = expr => `module Trial
version 1
type Entry { amount: Int, flag: Bool }
type Positive = Int where self > 0
fn map(q: Option<Int>, alt: Int) -> Int { match q { None => alt Some(q) => q } }
fn safe(q: Option<Int>) -> Result<Int, Int> {
  match q { Some(n) => if n == 0 { Err(7) } else { Ok(172 / n) } None => Err(-3) }
}
fn strict(q: Option<Positive>) -> Int { map(q, 13) }
fn only(q: Option<Int>) -> Option<Positive> { q }
fn chain(q: Option<Int>) -> Option<Int> {
  if map(q, 0) == 0 { None } else { Some(map(q, 7) + 1) }
}
fn change(q: Option<Int>, n: Int) -> Entry {
  let init = Entry { amount: n, flag: true }
  match q { None => init Some(x) => init with { amount: n - x, flag: false } }
}
fn always(q: Option<Int>, n: Int) -> Int { 5 }
fn zero(q: Option<Int>) -> Int {
  let val = map(q, 0)
  let ignored = 12 / val
  if val == 0 { 1 } else { 0 }
}
fn test(q: Option<Int>) -> Int { let value = 7 match q { None => value Some(value) => 90 / value } }
event { Quote(Option<Int>) }
states v1 { Ready terminal Done(Int) }
machine Trial(n: Int) {
  init() => enter Ready
  state Ready { on Quote(q) => enter Done(` + expr + `) }
}`;

const expressions = [
  "map(q,n)", "map(q,n+1)", "map(q,n*3)", "map(q,5/n)", "strict(q)", "map(only(q),n)",
  "zero(q)", "test(q)", "map(chain(q),n)",
  "match safe(q) { Ok(n) => n / 2 Err(x) => n + x }",
  "match q { Some(q) => map(Some(q - n),n) None => map(chain(Some(n)),0) }",
  "match q { Some(n) => if n != 0 && 15 / n < 3 { n * n } else { -n } None => 0 }",
  "match q { Some(n) => if n == 0 || 100 / n > 9 { 8 } else { 17 / n } None => 7 }",
  "match Some(n+1) { Some(v) => 0 None => 17 / 0 }",
  "match Some(n) { None => 8 / 0 Some(v) => map(q,v) }",
  "match safe(q) { Err(n) => n + 4 Ok(q) => q * n }",
  "always(Some(100 / n),map(q,n))", "always(only(q),8 / n)", "change(q,n).amount",
  "if change(q,n).flag { 9 } else { n }",
  "match chain(q) { None => 14 Some(v) => v / -3 }",
  "if n == 1 { strict(q) } else { map(q,3) }",
  "match if n == 0 { None } else { Some(n + 1) } { None => 100 Some(x) => 72 / x }",
  "match q { None => 1 Some(n) => map(Some(n),19) / (n + 1) }",
];

const counts = { checked:0, committed:0, rejected:0 };
async function audit(file, expr) {
  writeFileSync(file,source(expr));
  const { bindings:{ trialMachine:machine },digest } = await compile(gamma,file);
  const plan = inductionPlan(gamma,file,digest);
  const h = plan.handlers.find(x => x.event === "Quote");
  const [site] = h.sites, result = h.routes[0].updates.saved;
  assert.ok(site?.safe && result,expr);
  const eq = (key,v) => "(= " + h.vars[key] + " " + literal(v) + ")";
  const db = new SqliteGammaStore({ dbPath:":memory:", bootId:"audit", nowMs:() => 0 });
  let script = plan.smt;
  const expected = [];
  try {
    for (const n of values) for (const q of optional) {
      const id = "case" + (++counts.checked);
      db.createInstance(machine,id,{n});
      let mismatch;
      try {
        const { state } = db.dispatchEvent(machine,id,{kind:"Quote",payload:q});
        assert.equal(state.tag,"Done");
        counts.committed++;
        mismatch = "(or (not " + site.safe + ") (distinct " + result + " " + literal(state.value) + "))";
      } catch (e) {
        if (!(e instanceof ArithmeticError || e instanceof RefinementError)) throw e;
        assert.equal(db.getState(id).state.tag,"Ready");
        counts.rejected++;
        mismatch = site.safe;
      }
      const conditions = [h.domain,h.valid,site.when,eq("start.n",n),eq("input.#isSome",q.tag === "Some")];
      if (q.tag === "Some") conditions.push(eq("input.#Some",q.value));
      script += "(push 1)\n(assert (and " + conditions.join(" ") + "))\n(check-sat)\n" +
        "(assert " + mismatch + ")\n(check-sat)\n(pop 1)\n";
      expected.push("sat","unsat");
    }
  } finally { db.close(); }
  const r = spawnSync("z3",["-in","-smt2"],{ input:script,encoding:"utf8",timeout:15000 });
  assert.equal(r.status,0,r.stderr + r.stdout);
  assert.deepEqual(r.stdout.trim().split(/\r?\n/),expected,expr);
}

const dir = mkdtempSync(join(tmpdir(),"gamma-pure-audit-"));
try {
  for (const [i,expr] of expressions.entries()) await audit(join(dir,"trial" + i + ".gamma"),expr);
} finally { rmSync(dir,{recursive:true,force:true}); }
assert.deepEqual(counts,{checked:3744,committed:3132,rejected:612});
console.log(expressions.length,"programs matched the finite audit",counts);
