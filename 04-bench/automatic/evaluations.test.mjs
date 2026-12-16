import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { hash } from "../../compiler/bin/model/load.mjs";
import { inductionPlan, sourceFacts } from "../../compiler/bin/model/induction.mjs";
import { printInduction } from "../../compiler/bin/model/induction-text.mjs";

const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "gamma-expressions-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "main.gamma");
  const check = (source, keep = false) => {
    writeFileSync(file, source);
    const proof = sourceFacts(gamma, file, keep ? dir : undefined);
    assert.equal(proof.status, "proved", proof.error);
    assert.equal(proof.evaluation.status, "analyzed", proof.evaluation.error);
    return proof;
  };
  return { dir, file, check };
}

const program = (body, type = "Int", setup = "") => `module Trial
version 1
${setup}
states v1 { terminal End(Int) }
machine Trial(n: ${type}) {
  init() => {
    ${body}
  }
}`;
const labels = r => r.evaluation.sites.map(s => [s.label, s.status]);

test("a guard protects arithmetic only after the guard itself has been evaluated", t => {
  const { check } = setup(t);
  const run = s => labels(check(program(s)));
  assert.deepEqual(run("if n != 0 { enter End(17 / n) } else { enter End(0) }"), [["End","proved"]]);
  assert.deepEqual(run("if n == 0 { enter End(17 / n) } else { enter End(0) }"), [["End","open"]]);
  assert.deepEqual(run("if n == 0 || 17 / n == 1 { enter End(1) } else { enter End(0) }"), [["condition","proved"]]);
  assert.deepEqual(run("if 17 / n == 1 || n == 0 { enter End(1) } else { enter End(0) }"), [["condition","open"]]);
  assert.deepEqual(run("let unused = 1 / n\nif n != 0 { enter End(17 / n) } else { enter End(0) }"),
    [["let unused","open"],["End","proved"]]);
  assert.deepEqual(run("if n > 2 && n < 3 { enter End(1 / (n - n)) } else { enter End(0) }"), [["End","excluded"]]);
});

test("check intermediate arithmetic, target ranges, scalar helpers and validated input refinements", t => {
  const { check } = setup(t);
  const run = (...args) => labels(check(program(...args)));
  const bounded = "type Score = Int where self > 0 && self <= 5";
  assert.deepEqual(run("enter End(n + 1)", "Score", bounded), [["End","proved"]]);
  assert.deepEqual(run("enter End(n + 1)"), [["End","open"]]);
  assert.deepEqual(run("enter End((9007199254740991 + n) - n)", "Score", bounded), [["End","open"]]);
  const helper = "fn ratio(x: Int) -> Int { 120 / x }";
  assert.deepEqual(run("enter End(ratio(n))", "Int", helper), [["End","open"]]);
  assert.deepEqual(run("enter End(ratio(n))", "Score", bounded + "\n" + helper), [["End","proved"]]);
  const result = program("enter End(n - 1)", "Nat").replace("terminal End(Int)", "terminal End(Nat)");
  assert.deepEqual(labels(check(result)), [["End","open"]]);
  assert.deepEqual(labels(check(result.replace("n - 1", "n"))), [["End","proved"]]);
});

test("conditional string and unreachable value checks stay separate from proved rows", t => {
  const { check } = setup(t);
  const r = check(program('if n + "!" == "ok" { enter End(0) } else { enter End(1) }', "String"));
  assert.deepEqual(labels(r), [["condition","string-margin"]]);
  assert.equal(r.evaluation.counts.proved, 0);
  assert.equal(r.evaluation.sites[0].text.copies, 1);
  assert.equal(r.evaluation.sites[0].text.fixed, 1);
  const selection = "enter End(match n { Small => 1 Large => 0 })";
  const size = "type Size = Small | Large";
  const direct = check(program(selection,"Size",size));
  assert.deepEqual(labels(direct), [["End","proved"]]);
  assert.ok(direct.evaluation.proof);
  assert.deepEqual(labels(check(program(selection.replace("Large => 0","Large => 1 / 0"),"Size",size))),
    [["End","open"]]);
  // A tag beyond the record projection limit still cannot justify a proof.
  const boxes = ["Size","A","B","C","D"].map((ty,i)=>"type "+"ABCDE"[i]+" { item: "+ty+" }");
  const opaque = check(program(selection.replace("match n","match n"+".item".repeat(5)),
    "E",[size,...boxes].join("\n")));
  assert.deepEqual(labels(opaque), [["End","unsupported"]]);
  assert.equal(opaque.evaluation.proof, undefined);
  const empty = check(program("enter End(1 / (n - n))", "Never", "type Never = Int where self > 4 && self < 4"));
  assert.deepEqual(labels(empty), [["End","excluded"]]);
});

test("distinguish duration limits from entry clock arithmetic", t => {
  const { check } = setup(t);
  const timed = `module Delay
version 1
external Job { send readonly wait(timeout: Duration) -> Yes | TimedOut }
states v1 { Waiting Later terminal Done }
machine Delay(d: Duration) uses Job {
  init() => { send Job.wait(timeout: d) enter Waiting }
  state Waiting {
    on Job.wait::{Yes | TimedOut} => enter Later
  }
  state Later after 3s => Ready {
    on Ready => enter Done
  }
}`;
  const rows = check(timed);
  assert.deepEqual(labels(rows), [["Job.wait.timeout","open"],["arm Ready","clock-margin"],["arm Ready","clock-margin"]]);
  assert.equal(rows.evaluation.sites[1].marginMs, 3000);
  assert.deepEqual(labels(check(timed.replace("timeout: d", "timeout: 1s"))),
    [["Job.wait.timeout","proved"],["arm Ready","clock-margin"],["arm Ready","clock-margin"]]);
  const lines = [];
  printInduction(rows, s => lines.push(s));
  assert.match(lines.join("\n"), /3000/);
  assert.match(lines.join("\n"), /Job.wait.timeout/);
});

test("a separately replayable certificate depends on the saved-state induction and catches a false claim", t => {
  const { dir, file, check } = setup(t);
  const source = `module Ticket
version 1
event { Finish }
states v1 { Held(Int) terminal Done(Int) }
machine Ticket(n: Int) {
  init() => {
    if n > 0 { enter Held(n) } else { enter Done(0) }
  }
  state Held(v) { on Finish => enter Done(10 / v) }
}`;
  const r = check(source, true);
  assert.deepEqual(labels(r), [["Done","proved"]]);
  assert.equal(r.evaluation.proof.requires, r.proof.digest);
  const plan = inductionPlan(gamma, file, r.digest);
  const site = r.evaluation.sites[0];
  const text = readFileSync(join(dir, r.evaluation.proof.file), "utf8");
  assert.equal(hash(text), r.evaluation.proof.digest);
  const solve = input => {
    const cmd = spawnSync("z3", ["-in","-smt2"], { encoding: "utf8", input });
    assert.equal(cmd.status, 0, cmd.stderr + cmd.stdout);
    return cmd.stdout.trim();
  };
  assert.equal(solve(text), "unsat");
  const safe = plan.handlers[site.handler].sites[site.index].safe;
  assert.equal(solve(text.replace("(not " + safe + ")", "(not false)")), "sat");
  assert.deepEqual(labels(check(source.replace("n > 0", "n >= 0"))), [["Done","open"]]);
});
