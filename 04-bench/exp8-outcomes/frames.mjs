// Fixed examples. Sample real decisions up to and including all replies
// after the first payment or approved Pi finish. The driver is abstract.
import assert from "node:assert/strict";

export function sample(machine, paymentId) {
  const pi = machine.name === "Proposal";
  assert.ok(pi || machine.name === "Payout");
  const args = pi ? { id: "case-7" } : { id: paymentId, cents: 4200 };
  const ctx = machine.extractContext(args);
  const protocol = machine.protocol;
  protocol.arguments(args);
  protocol.context(ctx);
  function checked(step) {
    protocol.decision(machine.version, step, ctx);
    assert.equal(step.emits.length + step.cancelledAttempts.length, 0);
    return step;
  }
  let now = 0;
  function move(step, kind, payload) {
    const ev = { kind, payload, ...(kind === "Elapsed" ? { timerId: 1 } : {}) };
    protocol.event(ev);
    return checked(machine.step(step.nextState, ev, () => 1, now, ctx));
  }
  let first = checked(machine.init(args, () => 1, 0, ctx));
  if (pi) {
    assert.equal(first.outboxCmds[0].kind, "Tools.begin");
    first = move(first, "Tools.begin::Saved");
    assert.equal(first.outboxCmds[0].kind, "Tools.review");
    first = move(first, "Tools.review::Checked", { first: "ONE", second: "TWO" });
    first = move(first, "Approve");
    assert.deepEqual(first.timers, [{ name: "Elapsed", delayMs: 30 }]);
    now += first.timers[0].delayMs;
    first = move(first, "Elapsed");
  }

  const ids = new Map(), frames = [];
  function visit(step) {
    const key = JSON.stringify([step.nextState, step.outboxCmds]);
    if (ids.has(key)) return ids.get(key);
    const pc = frames.length + 1;
    assert.ok(pc <= 16 && step.timers.length === 0);
    ids.set(key, pc);
    const { tag, value } = step.nextState;
    const row = { kind: "", body: { id: "", cents: 0, text: "" }, receipt: "",
      success: 0, timeout: 0, crash: 0, missing: 0 };
    frames.push(row);
    if (machine.terminalTags.has(tag)) {
      assert.equal(step.outboxCmds.length, 0);
      if (tag === "NeedsReview") row.kind = "review";
      else {
        assert.equal(tag, pi ? "Done" : "Paid");
        row.kind = "confirmed";
        if (!pi) row.receipt = value;
      }
      return pc;
    }
    assert.equal(step.outboxCmds.length, 1);
    const [cmd] = step.outboxCmds;
    const read = cmd.readonly;
    assert.equal(cmd.kind, pi ? read ? "Tools.receipt" : "Tools.finish" : read ? "Bank.lookup" : "Bank.pay");
    row.kind = read ? "read" : "write";
    Object.assign(row.body, cmd.payload);
    const replies = [...machine.inputs.replies].filter(e => e.startsWith(cmd.kind + "::"));
    const success = read ? "Found" : pi ? "Saved" : "Posted";
    const reply = tag => cmd.kind + "::" + tag;
    assert.deepEqual(replies.sort(), [success, "TimedOut", read ? "Missing" : "UncertainCrash"].map(reply).sort());
    row.success = visit(move(step, reply(success), pi ? undefined : "receipt-1"));
    row.timeout = visit(move(step, reply("TimedOut")));
    if (read) row.missing = visit(move(step, reply("Missing")));
    else row.crash = visit(move(step, reply("UncertainCrash")));
    return pc;
  }
  assert.equal(visit(first), 1);
  assert.equal(frames[0].kind, "write");
  return frames;
}

function tla(value) {
  if (typeof value !== "object") return JSON.stringify(value);
  return "[" + Object.entries(value).map(([k, v]) => k + " |-> " + tla(v)).join(", ") + "]";
}

export function inputs(frames, pi, paymentId) {
  // The intended body and successful receipt do not come from the client.
  const order = pi ? { id: "case-7", cents: 0, text: "after:ONE,TWO" } : { id: paymentId, cents: 4200, text: "" };
  return "Approved == " + tla(order) + "\nExpectedReceipt == " + tla(pi ? "" : "receipt-1") +
    "\nClient == <<\n  " + frames.map(tla).join(",\n  ") + "\n>>";
}
