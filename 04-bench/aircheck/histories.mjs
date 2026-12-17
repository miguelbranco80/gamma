// The station's examples. Each step fixes the action, expected public answer,
// optional playout call and optional new contents of the cue table.
const submission = {
  cue: "dawn-8", producer: "Pia", reel: "R17", start: 41, stop: 69, budget: 30, live: false,
};
const cut = { cue: "dawn-8", reel: "R17", start: 41, length: 28 };
const one = { cue: "dawn-8", reel: "R17", start: 86399, length: 1 };
const add = ["add", cut];
const find = ["find", "dawn-8"];
const open = ["submit", "Needs a DJ"];
const reject = ["submit", "Doesn't fit"];
const clear = ["sign Omi", "Sending"];
const second = ["sign Omi", "Needs another DJ"];
const queued = ["step", "Queued", add, cut];

function story(name, fields, steps, initial = null) {
  return { name, args: { ...submission, ...fields }, steps, initial };
}

export const histories = [
  story("too little room for the ID", { budget: 29 }, [reject, ["step", "Doesn't fit"]]),
  story("empty", { stop: 41 }, [reject]),
  story("backwards", { stop: 12 }, [reject]),
  story("no break", { start: 0, stop: 1, budget: 0 }, [reject]),
  story("last second", { start: 86399, stop: 86400, budget: 3 }, [
    open, clear, ["step", "Queued", ["add", one], one],
  ]),
  story("studio, exact fit", {}, [
    open, ["sign Pia", "Needs a DJ"], ["pull Omi", "Needs a DJ"], clear,
    ["pull Pia", "Sending"], ["sign Zed", "Sending"], queued,
    ["restart", "Queued"], ["step", "Queued"],
  ]),
  story("withdraw early", { budget: 600 }, [
    open, ["pull Pia", "Withdrawn"], ["restart", "Withdrawn"], ["step", "Withdrawn"],
  ]),
  story("withdraw between signatures", { live: true }, [
    open, second, ["pull Omi", "Needs another DJ"], ["pull Pia", "Withdrawn"], ["step", "Withdrawn"],
  ]),
  story("live, two other people", { live: true }, [
    open, ["sign Pia", "Needs a DJ"], second, ["restart", "Needs another DJ"],
    ["sign Pia", "Needs another DJ"], second, ["sign Zed", "Sending"], queued,
  ]),
  story("same cut already there", {}, [open, clear, queued], cut),
  story("cue already in use", {}, [
    open, clear, ["step", "Cue taken", add], ["restart", "Cue taken"], ["step", "Cue taken"],
  ], { ...cut, reel: "R28" }),
  story("lost acknowledgement and slow read", {}, [
    open, clear, ["lose", "Checking", add, cut], ["restart", "Checking"],
    ["sign Zed", "Checking"], ["pull Pia", "Checking"], ["timeout", "Checking", find],
    ["restart", "Checking"], ["step", "Queued", find], ["step", "Queued"],
  ]),
  story("worker dies after insert", {}, [
    open, clear, ["crash", "Sending", add, cut], ["step", "Queued", find], ["step", "Queued"],
  ]),
  story("original request never arrived", { budget: 45 }, [
    open, clear, ["drop", "Checking", add], ["step", "Sending", find], ["restart", "Sending"], queued,
  ]),
  story("original arrives after missing read", { live: true }, [
    open, second, ["sign Zed", "Sending"], ["delay", "Checking", add],
    ["step", "Sending", find, cut], ["step", "Queued", add], ["step", "Queued"],
  ]),
  ...[{ start: 42 }, { length: 29 }, { reel: "R22" }].map(difference =>
    story("lost conflict on " + Object.keys(difference)[0], {}, [
      open, clear, ["lose", "Checking", add], ["step", "Cue taken", find],
    ], { ...cut, ...difference })),
];

export function expected({ initial, steps }) {
  let row = initial;
  return steps.map(([action, view, call, inserted]) => {
    if (inserted) row = inserted;
    return { action, view, calls: call ? [call] : [], rows: row ? [row] : [] };
  });
}
