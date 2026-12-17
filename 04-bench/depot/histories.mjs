// Each last argument is the complete expected instruction after this input.
// All departures from the initial revision are explicit.
const count = (revision, badge, units, instruction) =>
  ["counted", { revision, badge, units }, instruction];
const move = (revision, expected, instruction) =>
  ["moved", { revision, expected }, instruction];
const report = (revision, expected, counted, witness, confirmer) =>
  ({ bin: "D-24", revision, expected, counted, witness, confirmer });

export const start = { bin: "D-24", opening: { revision: 17, expected: 40 } };
export const histories = [
  {
    name: "first match",
    inputs: [
      count(16, "A", 40, "Count"),
      count(18, "A", 39, "Count"),
      count(17, "A", 40, "Balanced"),
    ],
    final: "Balanced",
  },
  {
    name: "surplus limit",
    inputs: [
      count(17, "A", 43, "Second count"),
      count(17, "B", 43, "Filing"),
    ],
    request: report(17, 40, 43, "A", "B"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "shortage limit",
    inputs: [
      count(17, "A", 37, "Second count"),
      count(17, "A", 37, "Second count"),
      count(17, "A", 38, "Second count"),
      count(17, "C", 37, "Filing"),
    ],
    request: report(17, 40, 37, "A", "C"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "major surplus",
    inputs: [
      count(17, "Q", 44, "Second count"),
      count(17, "R", 44, "Call lead"),
    ],
    final: "Call lead",
  },
  {
    name: "major shortage",
    inputs: [
      count(17, "Q", 36, "Second count"),
      count(17, "R", 36, "Call lead"),
    ],
    final: "Call lead",
  },
  {
    name: "third backs first",
    inputs: [
      count(17, "A", 41, "Second count"),
      count(17, "B", 42, "Third count"),
      count(17, "C", 41, "Filing"),
    ],
    request: report(17, 40, 41, "A", "C"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "third backs second",
    inputs: [
      count(17, "X", 19, "Second count"),
      count(17, "Y", 38, "Third count"),
      count(17, "Z", 38, "Filing"),
    ],
    request: report(17, 40, 38, "Y", "Z"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "repeat after split",
    inputs: [
      count(17, "A", 41, "Second count"),
      count(17, "B", 42, "Third count"),
      count(17, "B", 41, "Third count"),
      count(17, "A", 42, "Third count"),
      count(17, "D", 42, "Filing"),
    ],
    request: report(17, 40, 42, "B", "D"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "book wins on third",
    inputs: [
      count(17, "A", 39, "Second count"),
      count(17, "B", 40, "Third count"),
      count(17, "C", 40, "Balanced"),
    ],
    final: "Balanced",
  },
  {
    name: "all different",
    inputs: [
      count(17, "A", 41, "Second count"),
      count(17, "B", 42, "Third count"),
      count(17, "C", 43, "Call lead"),
    ],
    final: "Call lead",
  },
  {
    name: "repeated feed",
    inputs: [
      count(17, "A", 39, "Second count"),
      move(17, 40, "Second count"),
      move(16, 39, "Second count"),
      count(17, "B", 39, "Filing"),
    ],
    request: report(17, 40, 39, "A", "B"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "out of order",
    inputs: [
      move(22, 30, "Count"),
      move(21, 31, "Count"),
      count(22, "J", 30, "Balanced"),
    ],
    final: "Balanced",
  },
  {
    name: "ahead of feed",
    inputs: [
      count(17, "A", 39, "Second count"),
      count(18, "B", 39, "Second count"),
      count(16, "C", 39, "Second count"),
      count(17, "D", 39, "Filing"),
    ],
    request: report(17, 40, 39, "A", "D"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "restart after split",
    inputs: [
      count(17, "A", 39, "Second count"),
      count(17, "B", 41, "Third count"),
      move(19, 40, "Count"),
      count(17, "C", 41, "Count"),
      count(19, "B", 39, "Second count"),
      count(19, "C", 39, "Filing"),
    ],
    request: report(19, 40, 39, "B", "C"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "empty bin",
    inputs: [
      count(17, "A", 39, "Second count"),
      move(18, 1, "Count"),
      count(18, "B", 0, "Second count"),
      count(18, "C", 0, "Filing"),
      move(19, 25, "Filing"),
      count(19, "A", 25, "Filing"),
    ],
    request: report(18, 1, 0, "B", "C"),
    answer: "Filed", final: "Filed",
  },
  {
    name: "stale report",
    inputs: [
      count(17, "R", 42, "Second count"),
      count(17, "S", 42, "Filing"),
    ],
    request: report(17, 40, 42, "R", "S"),
    answer: "Stale", final: "Call lead",
  },
  {
    name: "lost reply",
    inputs: [
      count(17, "D", 41, "Second count"),
      count(17, "E", 41, "Filing"),
    ],
    request: report(17, 40, 41, "D", "E"),
    answer: "TimedOut", final: "Trace report",
  },
  {
    name: "interrupted after filing",
    inputs: [
      count(17, "D", 41, "Second count"),
      count(17, "E", 41, "Filing"),
    ],
    request: report(17, 40, 41, "D", "E"),
    answer: "Interrupt", final: "Trace report",
  },
];
