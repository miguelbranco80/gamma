import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const phases = ["Empty", "Accepted", "Sent", "Looking", "Queued", "Writing",
                "Watching", "Paid", "Cancelled"] as const;
const events = ["Submit", "Open", "Cancel", "Ack", "Lost", "Found", "Flush",
                "Uncertain", "Confirm"] as const;
const effects = ["Start", "Pay", "Stop", "Enqueue", "Lookup", "Write", "WriteBoth",
                 "Watch", "Answer"] as const;
export type Slot = 1 | 2;
export type Event = typeof events[number];
export type Phase = typeof phases[number];
export type State = { 1: Phase, 2: Phase, head: 0 | Slot };
export type Decision = { state: State, effect: typeof effects[number] };
export type Decide = (s: State, event: Event, who: Slot) => Decision | undefined;
export const other = (i: Slot): Slot => i === 1 ? 2 : 1;

// Handwritten TypeScript control. The active batch is an exclusive resource.
export const native: Decide = (s, event, i) => {
  const j = other(i);
  const answer = (phase: Phase, effect: Decision["effect"], head = s.head): Decision =>
    ({ state: { ...s, [i]: phase, head }, effect });
  switch (s[i]) {
    case "Empty":
      if (event === "Submit") return answer("Accepted", "Start");
      break;
    case "Accepted":
      if (event === "Open") return answer("Sent", "Pay");
      if (event === "Cancel") return answer("Cancelled", "Stop");
      break;
    case "Sent":
      if (event === "Ack") return answer("Queued", "Enqueue");
      if (event === "Lost") return answer("Looking", "Lookup");
      break;
    case "Looking":
      if (event === "Found") return answer("Queued", "Enqueue");
      break;
    case "Queued":
      if (event === "Flush" && s.head === 0) {
        if (s[j] === "Queued")
          return { state: { 1: "Writing", 2: "Writing", head: i }, effect: "WriteBoth" };
        return answer("Writing", "Write", i);
      }
      break;
    case "Writing":
    case "Watching":
      if (s.head !== i) break;
      if (event === "Uncertain" && s[i] === "Writing") return answer("Watching", "Watch");
      if (event === "Confirm") return answer("Paid", "Answer", s[j] === "Writing" ? j : 0);
      break;
    case "Paid":
    case "Cancelled":
      break;
    default:
      throw new Error("unknown stored phase");
  }
  return undefined;
};

function member<T extends string>(allowed: readonly T[], value: string): T {
  const result = allowed.find(x => x === value);
  if (!result) throw new Error("bad graph tag " + value);
  return result;
}
function decode(a: string, b: string, h: string): State {
  const head = Number(h);
  assert(head === 0 || head === 1 || head === 2);
  return { 1: member(phases, a), 2: member(phases, b), head };
}
const key = (s: State, event: Event, i: Slot) => [s[1], s[2], s.head, event, i].join(" ");

export function loadTable(path: string) {
  const table = new Map<string, Decision>();
  const states = new Map<string, State>();
  for (const line of readFileSync(path, "utf8").trim().split("\n")) {
    const fields = line.split(" ");
    assert.equal(fields.length, 9);
    const [a, b, h, event, who, x, y, k, effect] = fields;
    const i = Number(who);
    assert(i === 1 || i === 2);
    const old = decode(a, b, h);
    const state = decode(x, y, k);
    const id = key(old, member(events, event), i);
    assert(!table.has(id));
    table.set(id, { state, effect: member(effects, effect) });
    for (const s of [old, state]) states.set(JSON.stringify(s), s);
  }
  const decide: Decide = (s, e, i) => table.get(key(s, e, i));
  function compare() {
    let tested = 0;
    for (const s of states.values()) for (const e of events) for (const i of [1, 2] as const) {
      assert.deepEqual(decide(s, e, i), native(s, e, i), key(s, e, i));
      tested++;
    }
    return { states: states.size, transitions: table.size, tested };
  }
  return { decide, compare };
}
