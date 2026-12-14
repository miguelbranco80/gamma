// A finite environment for this application. Evaluate actual compiled decisions,
// retaining their concrete caller, outputs and Gamma line. A new event, state or
// command needs explicit coverage before this projection is usable.
import assert from "node:assert/strict";
import { isDeepStrictEqual as same } from "node:util";
import type { MachineDefinition, Option, StateTag, StepResult } from "@gamma/runtime";
import type { Entry, Evidence, Payment, PayoutInitArgs, PayoutStateV1 } from "./generated/payout.ts";
import type { PayoutStateV2 } from "./generated/payout-v2.ts";
import type { WriterStateV1 } from "./generated/writer.ts";

type Original = typeof import("./generated/payout.ts");
type Upgrade = typeof import("./generated/payout-v2.ts");
type Writer = typeof import("./generated/writer.ts");
type Step = StepResult<StateTag>;
type MachineSource = NonNullable<MachineDefinition<StateTag, unknown>["source"]>;
const q = JSON.stringify;
const bool = (b: boolean) => b ? "TRUE" : "FALSE";
const seq = (xs: number[]) => "<<" + xs.join(",") + ">>";
const callers = [1, 2];
const orders = [[1], [2], [1, 2], [2, 1]];
const none = { tag: "None" } as const;
const some = <T>(value: T) => ({ tag: "Some", value }) as const;
const batch = "batch/1";
const next = () => 7;
const args = (i: number): PayoutInitArgs => ({
  operation: q([i === 1 ? "A" : "B", "same"]), gross: 10001, payee: i === 1 ? "Ann" : "Bob", currency: "CHF",
});
// Independent values. Never compute the expected amount or evidence with the
// helper or recipient implementation that is under test.
const payment = (i: number): Payment => ({ ...args(i), fee: 100, net: 9901 });
const permit = (i: number) => "permit/" + args(i).operation;
const posting = (i: number) => "bank/" + args(i).operation;
const item = (i: number): Entry => ({ payment: payment(i), posting: posting(i) });
const receipt = (i: number): Evidence => ({
  operation: args(i).operation, posting: posting(i), entry: "entry/" + args(i).operation,
});
const frames = ["Authorizing", "Posting", "Looking", "Recording", "Cancelled", "Declined", "Paid"];

function original(i: number, stage: string): PayoutStateV1 {
  const saved = { permit: permit(i) };
  switch (stage) {
    case "Authorizing": return { tag: "Authorizing" };
    case "Posting": case "Looking": return { tag: stage, value: saved };
    case "Recording": return { tag: stage, value: { ...saved, posting: posting(i) } };
    case "Cancelled": case "Declined": return { tag: "Returned", value: { tag: stage } };
    case "Paid": return { tag: "Returned", value: { tag: "Paid", value: receipt(i) } };
    default: throw new Error("Unrepresented payout state " + stage);
  }
}

function upgraded(i: number, stage: string): PayoutStateV2 {
  const saved = { authorization: permit(i) };
  const prior = original(i, stage);
  switch (prior.tag) {
    case "Authorizing": case "Returned": return prior;
    case "Posting": case "Looking": return { tag: prior.tag, value: saved };
    case "Recording": return { tag: "Recording", value: { ...saved, posting: posting(i) } };
  }
}

function stageOf(v: number, i: number, s: StateTag) {
  const stage = frames.find(label => same((v === 1 ? original : upgraded)(i, label), s));
  if (!stage) throw new Error("Unrepresented saved frame " + q(s));
  return stage;
}

function channels(source: MachineSource, tags: string[], names: string[]) {
  assert.deepEqual(Object.keys(source.states).sort(), tags.sort(), source.file + " state coverage");
  const all = Object.values(source.states);
  assert.ok(all.every(s => !s.timer && !s.defer.length), "Timer or defer outside composition model");
  const actual = all.flatMap(s => Object.keys(s.on));
  assert.deepEqual(actual.sort(), names.sort(), source.file + " event coverage");
}

function origin(source: MachineSource, from?: string, kind?: string) {
  const line = from && kind ? source.states[from]?.on[kind] : source.init;
  assert.ok(line, "Missing source for " + from + " " + kind);
  return q(source.file + ":" + line);
}

function simple(step: Step) {
  assert.ok(step.entered && !step.deferred && !step.cancelledAttempts.length && !step.emits.length && !step.timers.length,
    "Unsupported step outside the finite projection");
  assert.ok(step.outboxCmds.length <= 1 && (step.transfers?.length ?? 0) <= 1, "Multiple commands in projection");
}

function sendMatches(s: Step, readonly: boolean, payload: unknown) {
  const cmd = s.outboxCmds[0];
  return !!cmd && cmd.readonly === readonly && cmd.timeoutMs === 5000 && cmd.safeUntilMs === undefined &&
    cmd.attemptId === next() && same(cmd.payload, payload);
}

function taskEffect(s: Step, i: number): [string, boolean] {
  simple(s);
  const cmd = s.outboxCmds[0], transfer = s.transfers?.[0], order = payment(i);
  if (transfer) {
    assert.ok(!cmd && transfer.kind === "call" && transfer.operation === "Ledger.record");
    return [transfer.operation, transfer.attemptId === next() && same(transfer.subject, item(i))];
  }
  if (!cmd) return ["None", true];
  switch (cmd.kind) {
    case "Approvals.check": case "Bank.lookup": return [cmd.kind, sendMatches(s, true, { order })];
    case "Bank.post": return [cmd.kind, sendMatches(s, false, { order, permit: permit(i) })];
    default: throw new Error("Unexpected task command " + cmd.kind);
  }
}

function cases(name: string, args: string, rows: string[], fallback = "{}") {
  return name + "(" + args + ") ==\n    CASE " + rows.join("\n      [] ") + "\n      [] OTHER -> " + fallback + "\n";
}

function eventInputs(i: number): Record<string, unknown> {
  return {
    Cancel: undefined, "Approvals.check::Denied": undefined,
    "Approvals.check::Granted": permit(i), "Approvals.check::TimedOut": undefined,
    "Bank.post::Posted": posting(i), "Bank.post::TimedOut": undefined, "Bank.post::UncertainCrash": undefined,
    "Bank.lookup::Found": posting(i), "Bank.lookup::NotFound": undefined, "Bank.lookup::TimedOut": undefined,
    "Ledger.record::Recorded": receipt(i),
  };
}

function callTables(a: Original, b: Upgrade) {
  const rows: string[] = [], observations: string[] = [], migrations: string[] = [];
  function collect<S extends StateTag>(mod: {
    payoutMachine: MachineDefinition<S, PayoutInitArgs, PayoutStateV1, PayoutInitArgs>;
    payoutViews: { v1(state: S): unknown; v2(state: S): unknown };
  }, frame: (i: number, stage: string) => S) {
    const machine = mod.payoutMachine, v = machine.version, src = machine.source!;
    channels(src, ["Authorizing", "Posting", "Looking", "Recording"], Object.keys(eventInputs(1)));
    assert.deepEqual(Object.keys(mod.payoutViews), ["v1", "v2"]);
    for (const i of callers) {
      const ctx = args(i);
      const move = (kind: string, out: Step, loc: string) => {
        const [effect, valid] = taskEffect(out, i);
        return "Call(" + [q(kind), q(stageOf(v, i, out.nextState)), q(effect), bool(valid), loc].join(", ") + ")";
      };
      const label = (stage: string) => "<<v,i,s>> = <<" + v + "," + i + "," + q(stage) + ">> -> ";
      rows.push(label("New") + "{" + move("Submit", machine.init(ctx, next, 0, ctx), origin(src)) + "}");
      for (const stage of frames) {
        const state = frame(i, stage);
        const paid = stage === "Paid", posted = stage === "Recording";
        const old = { status: state.tag === "Returned" ? stage : "Pending", receipt: paid ? some(posting(i)) : none };
        const current = { ...old, status: posted ? "Posted" : old.status,
          receipt: posted ? some(posting(i)) : old.receipt, entry: paid ? some(receipt(i).entry) : none };
        const matches = same(mod.payoutViews.v1(state), old) && same(mod.payoutViews.v2(state), current);
        observations.push(label(stage) + bool(matches));
        if (state.tag === "Returned") continue;
        const inputs = eventInputs(i);
        const moves = Object.keys(src.states[stage]!.on).map(kind =>
          move(kind, machine.step(state, { kind, payload: inputs[kind] }, next, 0, ctx), origin(src, stage, kind)));
        rows.push(label(stage) + "{\n          " + moves.join(",\n          ") + "}");
      }
    }
  }
  collect(a, original);
  collect(b, upgraded);
  for (const i of callers) for (const stage of frames) {
    const migrated = b.payoutMachine.migrate!(1, original(i, stage), args(i));
    migrations.push("<<i,s>> = <<" + i + "," + q(stage) + ">> -> " + q(stageOf(2, i, migrated)));
  }
  return [cases("Calls", "v,i,s", rows), cases("ViewsOK", "v,i,s", observations, 's = "New"'),
    cases("Migrate", "i,s", migrations, '"New"')].join("\n");
}

function cursor(ids: number[]) {
  return { head: item(ids[0]!), tail: ids.length === 1 ? none : some(item(ids[1]!)) };
}

function owner(entry: Entry) {
  const i = callers.find(id => same(item(id), entry));
  if (!i) throw new Error("Unrepresented ledger entry " + q(entry));
  return i;
}

function orderOf(value: { head: Entry; tail: Option<Entry> }) {
  return [owner(value.head), ...(value.tail.tag === "Some" ? [owner(value.tail.value)] : [])];
}

function writeTables(module: Writer) {
  const writer = module.writerMachine, src = writer.source!;
  channels(src, ["Writing", "Watching"], ["Storage.write::Submitted", "Storage.write::TimedOut",
    "Storage.write::UncertainCrash", "Storage.watch::Confirmed", "Storage.watch::TimedOut"]);
  const rows: string[] = [];
  for (const ids of orders) {
    const first = ids[0]!, other = 3 - first;
    const label = (tag: string) => '<<s,q>> = <<' + q(tag) + ',' + seq(ids) + '>> -> ';
    function move(kind: string, out: StepResult<WriterStateV1>, loc: string) {
      simple(out);
      const state = out.nextState;
      const after = state.tag === "Complete" ? [] : orderOf(state.value);
      const phase = state.tag === "Complete" ? "Idle" : state.tag;
      let valid = state.tag === "Complete" || same(state.value, cursor(after));
      const cmd = out.outboxCmds[0], answer = out.transfers?.[0];
      let to = 0;
      if (answer) {
        assert.ok(answer.kind === "reply" && answer.operation === "Ledger.record");
        const id = owner(answer.subject as Entry);
        // 3 means supplied but unverified evidence. The independent binding
        // must veto this transition even when both envelope fields match.
        to = same(answer.value, receipt(id)) ? id : 3;
      }
      if (cmd?.kind === "Storage.write") valid &&= sendMatches(out, false, { batch, ...cursor(ids) });
      else if (cmd?.kind === "Storage.watch") valid &&= sendMatches(out, true, { batch, item: item(after[0]!) });
      else if (cmd) throw new Error("Unrepresented Writer command " + cmd.kind);
      return "Write(" + [q(kind), q(phase), seq(after), q(cmd?.kind ?? "None"), to, bool(valid), loc].join(", ") + ")";
    }
    const start = writer.init({ batch, ...cursor(ids) }, next, 0, { batch });
    rows.push(label("Idle") + "{" + move("Flush", start, origin(src)) + "}");
    for (const tag of ["Writing", "Watching"] as const) {
      const state = { tag, value: cursor(ids) };
      const inputs: [string, string, unknown?][] = tag === "Writing" ? [
        ["Submitted", "Storage.write::Submitted"], ["WriteTimeout", "Storage.write::TimedOut"],
        ["WriteCrash", "Storage.write::UncertainCrash"],
      ] : [
        ["Confirmed", "Storage.watch::Confirmed", receipt(first)],
        ["Replay", "Storage.watch::Confirmed", receipt(other)],
        ["Cross", "Storage.watch::Confirmed", { ...receipt(first), posting: posting(other) }],
        ["Poison", "Storage.watch::Confirmed", { ...receipt(first), entry: receipt(other).entry }],
        ["WatchTimeout", "Storage.watch::TimedOut"],
      ];
      const moves = inputs.map(([name, kind, payload]) =>
        move(name, writer.step(state, { kind, payload }, next, 0, { batch }), origin(src, tag, kind)));
      rows.push(label(tag) + "{\n          " + moves.join(",\n          ") + "}");
    }
  }
  return cases("Writes", "s,q", rows);
}

export function sample(a: Original, b: Upgrade, w: Writer): string {
  assert.equal(a.payoutMachine.version, 1);
  assert.equal(b.payoutMachine.version, 2);
  assert.equal(w.writerMachine.version, 1);
  return callTables(a, b) + "\n" + writeTables(w);
}
