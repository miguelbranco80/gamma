// Owner examples. Positions, request sizes and expected amplitudes are handwritten.
const seek = frame => ({ frame });
const jog = by => ({ by });
const read = (name, early, first, count, peak, options) =>
  ({ name, early, first, count, peak, ...options });

export const examples = [
  read("start", [], 0, 8000, 29998),
  read("one-step", [jog(1)], 1, 8000, 32768),
  read("back-from-end", [seek(12000), jog(-12)], 11988, 12, 17001),
  { name: "end-after-jog", early: [jog(-12), seek(12000)], first: 12000, result: "EndOfTape" },
  { name: "past-end", early: [seek(11998), jog(5)], first: 12000, result: "EndOfTape" },
  read("overshoot", [seek(12600), jog(-200)], 11800, 200, 17001),
  read("underflow", [seek(30), jog(-50), jog(1)], 1, 8000, 32768),
  read("new-origin", [jog(3999), seek(4000), jog(2)], 4002, 7998, 32768),
  read("one-left", [seek(7000), seek(11999)], 11999, 1, 17001),
  read("one-second-left", [seek(4000)], 4000, 8000, 32768),
  read("restart", [seek(4000), jog(-1)], 3999, 8000, 32768, { restart: true }),
  read("late-jog", [seek(4000)], 8300, 3700, 17001, { late: jog(4300) }),
  read("late-seek", [jog(1)], 0, 8000, 29998, { late: seek(0) }),
  read("extremes", [seek(691200000), jog(-691200000)], 0, 8000, 29998),
  read("silence", [seek(2)], 2, 3, 0, { bytes: 10 }),
  { name: "empty", early: [jog(1)], bytes: 0, first: 0, result: "EndOfTape" },
  { name: "partial-sample", early: [seek(2)], bytes: 3, result: "CannotRead" },
  { name: "length-timeout", early: [jog(1)], timeout: "length", result: "TryAgain" },
  { name: "short-read", early: [seek(4000)], first: 4000, count: 8000, truncate: true, result: "CannotRead" },
  { name: "peak-timeout", early: [jog(1)], first: 1, count: 8000, timeout: "peak", result: "TryAgain" },
];

export function takeBytes() {
  const data = Buffer.alloc(12000 * 2);
  data.writeInt16LE(29998, 7999 * 2);
  data.writeInt16LE(-32768, 8000 * 2);
  data.writeInt16LE(-17001, 11999 * 2);
  return data;
}
