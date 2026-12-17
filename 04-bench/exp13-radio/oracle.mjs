// Evaluate the producer's rules from the submitted history. No Gamma imports.
const positions = ["opener", "feature", "closer"];

function sheetsAt(history, end) {
  return positions.map(position => history.slice(0, end)
    .filter(input => input.position === position)
    .sort((a, b) => b.revision - a.revision)[0]); // Stable sort keeps the first tie.
}

function timings(slot, [opener, feature, closer]) {
  const possible = [];
  for (let first = 0; first <= 10; first++) {
    for (let second = 0; second <= 10; second++) {
      if (first > opener.outro || first > feature.intro) continue;
      if (second > feature.outro || second > closer.intro) continue;
      const solo = feature.seconds - first - second;
      if (solo < 2) continue;
      const drift = opener.seconds + solo + closer.seconds - slot;
      possible.push({ first, second, drift });
    }
  }
  possible.sort((a, b) =>
    Math.abs(a.drift) - Math.abs(b.drift) ||
    Math.abs(a.first - a.second) - Math.abs(b.first - b.second) ||
    b.first - a.first);
  const best = possible[0];
  const status = ["Short", "Ready", "Long"][1 + Math.sign(best.drift)];
  return { status, ...best };
}

export function expected(slot, history) {
  for (const [index, input] of history.entries()) {
    if (!input.publish) continue;
    const sheets = sheetsAt(history, index);
    if (positions.every((pos, i) => sheets[i]?.revision === input.publish[pos])) {
      return { ...input.publish, ...timings(slot, sheets) };
    }
  }

  const sheets = sheetsAt(history, history.length);
  const revisions = positions.map((position, i) => [position, sheets[i]?.revision ?? 0]);
  return { ...Object.fromEntries(revisions), status: "Open", first: 0, second: 0, drift: 0 };
}
