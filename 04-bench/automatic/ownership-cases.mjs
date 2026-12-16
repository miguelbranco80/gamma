import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { invoke } from "./bare.mjs";

export const gamma = resolve(import.meta.dirname, "../../compiler/bin/gamma");

export function inspect(t, source, status = "analyzed") {
  const dir = mkdtempSync(join(tmpdir(), "gamma-held-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ticket.gamma");
  writeFileSync(file, source);
  const run = invoke(dir, gamma, ["verify", file, "--automatic", "--json"]);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, status, JSON.stringify(report.diagnostics));
  const releases = report.requestSources?.releases;
  return { dir, file, report, releases, sites: releases.flatMap(r => r.sites) };
}

export const direct = `module Ticket
version 1
linear type Lease { key: String }
external Desk {
  send readonly finish(target: String, timeout: Duration) -> Done closes Lease(key: target) | TimedOut
}
states v1 { Waiting(Lease) terminal Closed }
machine Ticket(order: String) uses Desk {
  init() => {
    let owned = Lease { key: order }
    send Desk.finish(owned.key, timeout: 5s)
    enter Waiting(owned)
  }
  state Waiting(held) {
    on Desk.finish::Done => { close held enter Closed }
    on Desk.finish::TimedOut => {
      send Desk.finish(held.key, timeout: 5s)
      stay Waiting(held)
    }
  }
}`;

export const copy = `let fresh = Lease { key: held.key }
      close fresh
      send Desk.finish(held.key, timeout: 5s)
      enter Waiting(held)`;
export const fabricated = direct.replace("close held enter Closed", copy);

// Two channels are racing to finish one lease. The left answer renews
// the lease while the original request on the right can still answer.
export const stale = `module Ticket
version 1
linear type Lease { key: String }
external Desk {
  send readonly finish(target: String, timeout: Duration) -> Done closes Lease(key: target) | TimedOut lanes(left, right)
}
states v1 { Waiting { held: Lease, renewed: Bool } terminal Closed }
machine Ticket(order: String) uses Desk {
  init() => {
    let owned = Lease { key: order }
    send Desk.finish.left(owned.key, timeout: 5s)
    send Desk.finish.right(owned.key, timeout: 5s)
    enter Waiting { held: owned, renewed: false }
  }
  state Waiting(s) {
    on Desk.finish.left::Done => {
      let replacement = Lease { key: s.held.key }
      close s.held
      stay Waiting { held: replacement, renewed: true }
    }
    on Desk.finish.right::Done => {
      close s.held
      enter Closed
    }
    on Desk.finish.left::TimedOut => stay Waiting(s)
    on Desk.finish.right::TimedOut => { send Desk.finish.right(s.held.key, timeout: 5s) stay Waiting(s) }
  }
}`;

export const reissued = stale.replace("stay Waiting { held: replacement",
  "send Desk.finish.right(replacement.key, timeout: 5s)\n      enter Waiting { held: replacement");

export const concurrent = stale.replace(" lanes(left, right)", "")
  .replaceAll(".left(", "(").replaceAll(".right(", "(")
  .replace("on Desk.finish.left::Done => {", "on Desk.finish::Done => if !s.renewed {")
  .replace("on Desk.finish.right::Done => {", "else {")
  .replace("on Desk.finish.left::TimedOut => stay Waiting(s)", "")
  .replace("on Desk.finish.right::TimedOut", "on Desk.finish::TimedOut");

export const twins = `module Twin
version 1
linear type Ticket { label: String }
external Rack {
  send readonly clear(label: String, timeout: Duration)
    -> Cleared closes Ticket(label) | TimedOut
}
event { Switch }
states v1 { Busy { left: Ticket, right: Ticket } Last(Ticket) terminal Done }
machine Twin(order: String) uses Rack {
  init() => {
    send Rack.clear(order, timeout: 1s)
    enter Busy { left: Ticket { label: order }, right: Ticket { label: order } }
  }
  state Busy(s) {
    on Switch => stay Busy { left: s.right, right: s.left }
    on Rack.clear::TimedOut => stay Busy(s)
    on Rack.clear::Cleared => {
      close s.left
      send Rack.clear(s.right.label, timeout: 1s)
      enter Last(s.right)
    }
  }
  state Last(t) {
    ignore Switch
    on Rack.clear::TimedOut => { send Rack.clear(t.label, timeout: 1s) stay Last(t) }
    on Rack.clear::Cleared => { close t enter Done }
  }
}`;
