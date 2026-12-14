// All histories of length 0 through 3 over these six deliveries. A receipt
// belongs to the last request and is numbered from the first commit.
export const approvals = [
  { operation: "A", body: { id: "case-1", cents: 4200 } },
  { operation: "B", body: { id: "case-2", cents: 4200 } },
];
const [a, b] = approvals;
const alphabet = [a, b, { ...a, body: b.body }, { ...b, body: a.body },
  { ...a, body: { ...a.body, cents: 4201 } }, { ...a, operation: "X" }];

export function* attempts(prior = []) {
  yield prior;
  if (prior.length < 3)
    for (const r of alphabet) yield* attempts([...prior, r]);
}

function equation({ requests, entries, receipt }, comparison) {
  const list = entries => "[" + entries.map(({ operation, body: { id, cents } }) =>
    "(" + JSON.stringify(operation) + ", " + JSON.stringify(id) + ", " + cents + ")").join(", ") + "]";
  return "observe " + list(requests) + " " + comparison + " (" + list(entries) + ", " +
    (receipt === null ? "none" : "some " + receipt) + ") := by decide\n";
}

export function examples(cases, stale) {
  return `
def approvals : Approvals
  | "A" => some ("case-1", 4200)
  | "B" => some ("case-2", 4200)
  | _ => none

def observe (requests : List Entry) : List Entry × Option Nat :=
  let rows := (run approvals requests.reverse).reverse
  let receipt := match requests.getLast? with
    | none => none
    | some last => if last ∈ rows then some (rows.idxOf last + 1) else none
  (rows, receipt)

` + cases.map(c => "example : " + equation(c, "=")).join("") +
    stale.map(c => "example : " + equation(c, "≠")).join("");
}
