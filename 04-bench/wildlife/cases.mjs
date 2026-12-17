// Handwritten observations from BRIEF.md. Each step names the millisecond,
// input and expected desk display immediately after that input.
// The final list records every camera call, including refusals.
// Columns are start time, station, episode, direction, frames and saved (0/1).
export const setup = { station: "Oak", episode: "autumn-17" }
const west = (strength, station = "Oak") => ({ station, west: true, strength })
const east = (strength, station = "Oak") => ({ station, west: false, strength })

export const cases = [
  ["quiet station", [
    [0, west(100, "Ash"), "waiting"],
    [10, east(59), "waiting"],
    [20_000, "pump", "waiting"],
    [20_100, "stop", "stopped"],
  ], []],
  ["last millisecond", [
    [50, west(59), "waiting"],
    [100, west(60), "tracking"],
    [4_099, east(60), "queued"],
    [6_099, "pump", "saved SD-1"],
  ], [[6_099, "Oak", "autumn-17", "east", 3, 1]]],
  ["east first", [
    [0, east(72), "tracking"],
    [0, west(63), "queued"],
    [0, "pump", "saved SD-1"],
  ], [[0, "Oak", "autumn-17", "west", 3, 1]]],
  ["west first", [
    [0, west(63), "tracking"],
    [0, east(72), "queued"],
    [0, "pump", "saved SD-1"],
  ], [[0, "Oak", "autumn-17", "east", 3, 1]]],
  ["other station between hits", [
    [0, east(64), "tracking"],
    [20, west(99, "Ash"), "tracking"],
    [200, west(59), "tracking"],
    [4_000, "pump", "missed"],
  ], []],
  ["no upgrade from a repeat", [
    [0, west(89), "tracking"],
    [3_999, west(99), "tracking"],
    [4_000, "pump", "missed"],
  ], []],
  ["first survives restart", [
    [0, west(90), "tracking"],
    [700, "reopen", "tracking"],
    [1_100, west(66), "tracking"],
    [3_999, "pump", "tracking"],
    [4_000, "pump", "saved SD-1"],
  ], [[4_000, "Oak", "autumn-17", "unknown", 1, 1]]],
  ["pair at the cutoff", [
    [0, west(84), "tracking"],
    [4_000, east(88), "tracking"],
    [4_000, "pump", "missed"],
  ], []],
  ["late arrival before alarm", [
    [0, east(97), "tracking"],
    [4_001, west(96), "tracking"],
    [5_999, "pump", "saved SD-1"],
  ], [[5_999, "Oak", "autumn-17", "unknown", 1, 1]]],
  ["alarm at the shutter cutoff", [
    [0, west(91), "tracking"],
    [6_000, "pump", "missed"],
  ], []],
  ["queued across restart", [
    [0, east(90), "tracking"],
    [2_300, west(80), "queued"],
    [5_500, "reopen", "queued"],
    [6_000, "pump", "missed"],
  ], []],
  ["overdue stop", [
    [0, west(100), "tracking"],
    [4_500, "stop", "stopped"],
    [4_800, "pump", "stopped"],
  ], []],
  ["stop after crossing", [
    [0, east(68), "tracking"],
    [1_000, west(93), "queued"],
    [1_001, "stop", "queued"],
    [1_002, east(97), "queued"],
    [1_003, "pump", "saved SD-1"],
  ], [[1_003, "Oak", "autumn-17", "west", 3, 1]]],
  ["no space", [
    [0, west(93), "tracking"],
    [4_000, "full", "full"],
    [4_100, "pump", "full"],
  ], [[4_000, "Oak", "autumn-17", "unknown", 1, 0]]],
  ["late receipt", [
    [0, east(70), "tracking"],
    [3_200, west(66), "queued"],
    [5_999, "slow", "saved SD-1"],
  ], [[5_999, "Oak", "autumn-17", "west", 3, 1]]],
  ["timeout after exposure", [
    [0, east(91), "tracking"],
    [4_050, "timeout", "inspect"],
    [4_100, "reopen", "inspect"],
    [4_200, "pump", "inspect"],
  ], [[4_050, "Oak", "autumn-17", "unknown", 1, 1]]],
  ["worker dies after exposure", [
    [0, west(70), "tracking"],
    [1_000, east(68), "queued"],
    [1_500, "crash", "queued"],
    [1_600, "pump", "inspect"],
    [2_000, "reopen", "inspect"],
    [2_500, "pump", "inspect"],
  ], [[1_500, "Oak", "autumn-17", "east", 3, 1]]],
]
