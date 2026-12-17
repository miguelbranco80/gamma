const opener = (revision, seconds, intro, outro) => ({ position: "opener", revision, seconds, intro, outro });
const feature = (revision, seconds, intro, outro) => ({ position: "feature", revision, seconds, intro, outro });
const closer = (revision, seconds, intro, outro) => ({ position: "closer", revision, seconds, intro, outro });
const publish = (opener, feature, closer) => ({ publish: { opener, feature, closer } });
const result = (status, opener, feature, closer, first, second, drift) =>
  ({ status, opener, feature, closer, first, second, drift });

const a = opener(3, 30, 1, 7);
const b = feature(7, 40, 6, 8);
const c = closer(4, 30, 5, 4);
const live = publish(3, 7, 4);
const brief = [opener(1, 30, 0, 10), feature(2, 12, 10, 10), closer(3, 30, 10, 0), publish(1, 2, 3)];
const top = Number.MAX_SAFE_INTEGER;

// Hand-calculated answers anchor the independent search, including open states.
export const examples = [
  ["an early request expires", 91, [a, live, c, b], result("Open", 3, 7, 4, 0, 0, 0)],
  ["a missing opener", 91, [c, b, live], result("Open", 0, 7, 4, 0, 0, 0)],
  ["stale feature", 91, [a, b, c, publish(3, 6, 4)], result("Open", 3, 7, 4, 0, 0, 0)],
  ["odd overlap", 91, [c, b, a, live], result("Ready", 3, 7, 4, 5, 4, 0)],
  ["one second short", 101, [a, b, c, live], result("Short", 3, 7, 4, 0, 0, -1)],
  ["solo minimum", 60, brief, result("Long", 1, 2, 3, 5, 5, 2)],
  ["solo minimum fits", 62, brief, result("Ready", 1, 2, 3, 5, 5, 0)],
  ["tight first fade", 93, [opener(3, 30, 0, 1), b, closer(4, 30, 10, 4), live],
    result("Ready", 3, 7, 4, 1, 6, 0)],
  ["tight second fade", 92, [opener(3, 30, 0, 10), feature(7, 40, 10, 9), closer(4, 30, 1, 8), live],
    result("Ready", 3, 7, 4, 7, 1, 0)],
  ["equal revision conflicts", 91, [b, a, feature(7, 70, 0, 0), c, live],
    result("Ready", 3, 7, 4, 5, 4, 0)],
  ["metadata correction", 91, [b, a, c, feature(8, 40, 6, 8), publish(3, 8, 4)],
    result("Ready", 3, 8, 4, 5, 4, 0)],
  ["feature changes both limits", 91, [a, b, c, feature(8, 40, 1, 2), publish(3, 8, 4)],
    result("Long", 3, 8, 4, 1, 2, 6)],
  ["future revision arrives after request", 91, [a, b, c, publish(3, 8, 4), feature(8, 41, 6, 8)],
    result("Open", 3, 8, 4, 0, 0, 0)],
  ["replacement changes the outro", 91, [opener(1, 24, 5, 1), c, b, a, opener(2, 42, 6, 4), live],
    result("Ready", 3, 7, 4, 5, 4, 0)],
  ["no usable handles", 20, [opener(3, 12, 5, 0), feature(7, 12, 2, 3), closer(4, 12, 0, 6), live],
    result("Long", 3, 7, 4, 0, 0, 16)],
  ["upper limits", 3600, [opener(top, 1200, 10, 10), feature(7, 1200, 10, 10),
    closer(4, 1200, 10, 10), publish(top, 7, 4)], result("Ready", top, 7, 4, 0, 0, 0)],
  ["published decisions stand", 91, [a, c, b, live, feature(9, 62, 0, 1), publish(3, 9, 4)],
    result("Ready", 3, 7, 4, 5, 4, 0)],
].map(([name, slot, history, answer]) => ({ name, slot, history, answer }));

export const restart = {
  name: "reopen during corrections and after publication",
  slot: 91,
  history: [
    live, c, opener(2, 51, 0, 1), b, a, opener(1, 80, 2, 7),
    publish(3, 6, 4), live, closer(8, 80, 8, 1), publish(3, 7, 8),
  ],
  reopenAfter: [3, 5, 7, 8],
  answer: result("Ready", 3, 7, 4, 5, 4, 0),
};

export function* histories() {
  const orders = ["012", "021", "102", "120", "201", "210"];
  for (const order of orders) {
    const cuts = [a, b, c];
    const sequence = [...order].map(i => cuts[i]);
    for (let index = 0; index <= 3; index++) {
      yield {
        name: `publish ${order} at ${index}`, slot: 91,
        history: [...sequence.toSpliced(index, 0, live), feature(8, 48, 2, 2), publish(3, 8, 4)],
      };
    }
    for (const position of [0, 1, 2]) {
      const old = { ...cuts[position], revision: 1, seconds: 60, intro: 0, outro: 0 };
      const wrong = { ...live.publish, [old.position]: 1 };
      for (let index = 0; index <= 3; index++) {
        yield {
          name: `correction ${order} ${old.position} at ${index}`, slot: 91,
          history: [...sequence.toSpliced(index, 0, old), { publish: wrong }, old, live],
        };
      }
    }
  }

  // At each pair of join limits try the raw duration, a gap and several
  // overlaps on both sides of the possible dry-time boundary.
  for (const left of [0, 1, 4, 7, 10]) {
    for (const right of [0, 1, 5, 8, 10]) {
      for (const length of [12, 17, 24]) {
        const cuts = [opener(3, 30, 2, left), feature(7, length, 10, 10), closer(4, 30, right, 3)];
        for (const need of [-2, -1, 0, 1, 2, 5, 9, 10, 11, 15, 19, 20, 21]) {
          const order = orders[(left + right + length + need) % orders.length];
          const history = [...order].map(i => cuts[i]);
          yield {
            name: `limits ${left} ${right} length ${length} need ${need}`,
            slot: 60 + length - need,
            history: [...history, live],
          };
        }
      }
    }
  }
}

export function* timingInputs() {
  // Either side can set the tighter limit on each join.
  const limits = [[10, 10]];
  for (let n = 0; n < 10; n++) limits.push([n, 10], [10, n]);
  for (const [aOut, bIn] of limits) {
    for (const [bOut, cIn] of limits) {
      for (let length = 12; length <= 22; length++) {
        const cuts = [opener(3, 30, 10, aOut), feature(7, length, bIn, bOut), closer(4, 30, cIn, 10)];
        const draft = Object.fromEntries(cuts.map(({ position, ...sheet }) => [position, sheet]));
        for (let need = -1; need <= 21; need++) {
          yield { slot: 60 + length - need, draft, history: [...cuts, live] };
        }
      }
    }
  }
}
