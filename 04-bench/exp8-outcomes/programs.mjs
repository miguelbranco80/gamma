// Use the real programs. Only the copies under the experiment's output
// directory acquire guards or the deliberately broken handlers.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const binary = resolve(here, "../../compiler/bin/gamma");
const read = name => readFileSync(resolve(here, name), "utf8");
const payout = read("../exp2-payout/intro/payout.gamma");
const proposal = read("../exp7-pi/proposal.gamma");
const checked = source => source + "\n" + read("payment.gamma.in");
function edit(source, old, replacement) {
  assert.equal(source.split(old).length, 2, old);
  return source.replace(old, replacement);
}

const wrongId = edit(payout, "send Bank.pay(id, cents", 'send Bank.pay("other", cents');
const retry = edit(payout, "on Bank.pay::{TimedOut | UncertainCrash} => {", `on Bank.pay::UncertainCrash => {
      send Bank.pay(id, cents, timeout: 5s)
      enter Paying
    }
    on Bank.pay::TimedOut => {`);
const repeatFinish = edit(edit(proposal, "send Tools.receipt", "send Tools.finish"), "enter Looking", "enter Recording");
const repeatPosted = edit(edit(edit(payout, "  Paying\n", "  Paying\n  Repeating\n"),
  "      enter Paid(receipt)\n    }\n    on Bank.pay::", `      send Bank.pay(id, cents, timeout: 5s)
      enter Repeating
    }
    on Bank.pay::`),
  "  state Checking {", `  state Repeating {
    on Bank.pay::Posted(receipt) => { enter Paid(receipt) }
    on Bank.pay::{TimedOut | UncertainCrash} => { enter NeedsReview }
  }

  state Checking {`);

export const subjects = {
  payout, wrongId, proposal, repeatFinish,
  guarded: checked(payout), wrongGuarded: checked(wrongId),
  wrongAmount: checked(edit(payout, "send Bank.pay(id, cents", "send Bank.pay(id, 4201")),
  wrongLookup: checked(edit(payout, "send Bank.lookup(id,", 'send Bank.lookup("other",')),
  retry: checked(retry), repeatPosted: checked(repeatPosted),
};

export const policies = {
  intro: read("../exp2-payout/intro/payout.policy"),
  pi: read("../exp7-pi/proposal.policy"),
  once: read("one-payment.policy"),
};

export function gamma(cwd, args, status = 0) {
  const run = spawnSync(binary, args, { cwd, encoding: "utf8", timeout: 90000 });
  assert.ifError(run.error);
  assert.equal(run.status, status, run.stderr + run.stdout);
  return run.stdout;
}

export function compile(dir, name) {
  return compileSource(dir, subjects[name]);
}

export function compileSource(dir, source) {
  mkdirSync(dir);
  writeFileSync(join(dir, "main.gamma"), source);
  gamma(dir, ["check", "main.gamma"]);
  gamma(dir, ["build", "main.gamma", "client.ts", "--local"]);
  return join(dir, "client.ts");
}
