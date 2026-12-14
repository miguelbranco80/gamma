import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const gamma = resolve(here, "../../../../compiler/bin/gamma");
const quote = JSON.stringify;
const set = xs => "{" + [...xs].map(x => quote(x)).join(", ") + "}";

export const apps = {
  Deadline: { path: "../deadline.gamma", progress: ["Waiting"], properties: ["Live_settles"] },
  Proposal: { path: "../../proposal.gamma", progress: ["Delaying", "Recording", "Looking"],
    properties: ["Live_settles"], invariants: ["Inv_has_receipt"] },
  Payout: { path: "../../../exp2-payout/intro/payout.gamma", progress: ["Paying", "Checking"] },
  Parallel: { path: "../parallel.gamma", progress: ["Waiting"] },
};

// This is an experiment on four named programs, not a general TLA+ linker.
// Use the compiled binding for timer names, reply sets and caller transitions.
// The operation modes are literal fields in the emitted protocol layout.
export async function build(name, dir) {
  const app = apps[name];
  const source = resolve(here, app.path);
  const binding = join(dir, name + ".ts");
  execFileSync(gamma, ["tla", source, dir]);
  execFileSync(gamma, ["build", source, binding, "--local"]);
  const code = readFileSync(binding, "utf8");
  const model = readFileSync(join(dir, name + ".tla"), "utf8");
  const machine = (await import(binding))[name[0].toLowerCase() + name.slice(1) + "Machine"];
  assert.equal(machine.name, name);
  const states = Object.entries(machine.source.states);
  const { events, replies, timers } = machine.inputs;
  assert.ok(states.every(([,s]) => !s.defer.length));
  assert.ok(app.progress.every(tag => Object.hasOwn(machine.source.states, tag)));
  assert.ok(!machine.local);
  const modes = Object.fromEntries([...code.matchAll(/^ +"([\w.]+)": \{ mode: "(read|write)",/gm)]
    .map(([,op,mode]) => [op, mode]));
  const ops = Object.keys(modes);
  assert.ok(ops.length > 0);
  assert.deepEqual(new Set(ops), new Set([...replies].map(r => r.split("::")[0])));
  const writes = ops.filter(op => modes[op] === "write");
  const uncertain = writes.map(op => op + "::UncertainCrash");
  for (const op of ops) {
    assert.ok(replies.has(op + "::TimedOut"));
    assert.equal(replies.has(op + "::UncertainCrash"), writes.includes(op));
  }
  // Unknown event tags silently stutter in StepForEvent. Require exact mappings.
  for (const ev of [...replies, ...timers, ...events]) assert.ok(model.includes('ev = ' + quote(ev) + ' ->'), ev);
  const multi = model.includes("outbox \\subseteq OutboxOps");
  assert.ok(multi || model.includes("outbox \\in OutboxOps"));
  const cases = (x, pairs, other) => (pairs.length ? "CASE " + pairs.map(([k, value]) =>
    x + " = " + quote(k) + " -> " + value).join(" [] ") + " [] OTHER -> " : "") + other;
  const lines = [
    "Work == " + (multi ? "outbox" : 'IF outbox = "NONE" THEN {} ELSE {outbox}'),
    "Ops == " + set(ops),
    "Reads == " + set(ops.filter(op => modes[op] === "read")),
    "Uncertain == " + set(uncertain),
    "UncertainFor(op) == " + cases("op", writes.map(op => [op, quote(op + "::UncertainCrash")]), '""'),
    "ProgressFrom == " + set(app.progress),
    "Answers(op) == " + cases("op", ops.map(op => [op,
      set([...replies].filter(ev => ev.startsWith(op + "::") && !uncertain.includes(ev)))]), "{}"),
    "TimedStates == " + set(states.filter(([,s]) => s.timer).map(([tag]) => tag)),
    "Alarm(s) == " + cases("s", states.filter(([,s]) => s.timer).map(([tag,s]) => [tag,quote(s.timer)]), '""'),
    "Inputs(s) == " + cases("s", states.map(([tag,s]) =>
      [tag,set(Object.keys(s.on).filter(ev => events.has(ev)))]).filter(([,v]) => v !== "{}"), "{}"),
  ];
  const template = readFileSync(join(here, "Managed.tla.in"), "utf8");
  writeFileSync(join(dir, "Managed.tla"), template.replace("@APP@", name).replace("@INTERFACE@", lines.join("\n")));
  return { binding, machine, modes };
}
