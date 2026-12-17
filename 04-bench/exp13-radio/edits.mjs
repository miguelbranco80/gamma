const latest = "if incoming.revision > saved.revision { incoming } else { saved }";
const split = `let first = lower(left, higher(overlap - right, (overlap + 1) / 2))
  let second = overlap - first`;
const publish = `if p.opener == d.opener.revision && p.feature == d.feature.revision && p.closer == d.closer.revision {
        enter Published(mix(d, slot))
      } else {
        stay Editing(d)
      }`;

export function programs(source) {
  function edit(id, kind, description, before, after) {
    if (source.split(before).length !== 2 || before === after) {
      throw new Error(`${id} needs exactly one distinct edit`);
    }
    return { id, kind, description, source: source.replace(before, () => after) };
  }

  return [
    { id: "original", kind: "original", source },
    edit("m01", "fault", "Subtract the first fade twice when reporting drift.",
      "raw - first - second - slot", "raw - first - first - slot"),
    edit("m02", "fault", "Look up the feature's saved sheet when updating the closer.",
      "latest(d.closer, e.sheet)", "latest(d.feature, e.sheet)"),
    edit("m03", "fault", "Deduplicate identical timings and lose the newer revision number.",
      latest, `let unchanged = saved.seconds == incoming.seconds && saved.intro == incoming.intro && saved.outro == incoming.outro
  if saved.revision > 0 && unchanged { saved } else {
    ${latest}
  }`),
    edit("m04", "policy", "Require three seconds of solo feature audio.",
      "d.feature.seconds - 2", "d.feature.seconds - 3"),
    edit("m05", "control", "Test whether the saved sheet wins first.",
      latest, "if saved.revision >= incoming.revision { saved } else { incoming }"),
    edit("m06", "fault", "Balance the first fade without checking what the second can absorb.",
      "higher(overlap - right, (overlap + 1) / 2)", "(overlap + 1) / 2"),
    edit("m07", "policy", "Let the presenter fill a one-second gap on any Ready mix.",
      "if drift < 0", "if drift < -1"),
    edit("m08", "policy", "Allow editors to resubmit a revision with last arrival winning.",
      "incoming.revision > saved.revision", "incoming.revision >= saved.revision"),
    edit("m09", "fault", "Accept an outdated feature revision if it has already been surpassed.",
      "p.feature == d.feature.revision", "p.feature <= d.feature.revision"),
    edit("m10", "control", "Start the split with the smaller half on the second join.",
      split, `let second = lower(right, higher(overlap - left, overlap / 2))
  let first = overlap - second`),
    edit("m11", "fault", "Read the closer's outro limit at its entrance.",
      "lower(d.feature.outro, d.closer.intro)", "lower(d.feature.outro, d.closer.outro)"),
    edit("m12", "policy", "Give the opener as much overlap as possible at the best duration.",
      "lower(left, higher(overlap - right, (overlap + 1) / 2))", "lower(left, overlap)"),
    edit("m13", "control", "Handle a slot with time to spare before capping the overlap.",
      "lower(capacity, higher(0, raw - slot))", "if slot >= raw { 0 } else { lower(raw - slot, capacity) }"),
    edit("m14", "fault", "Apply the solo time requirement to the opener's duration.",
      "d.feature.seconds - 2", "d.opener.seconds - 2"),
    edit("m15", "control", "Reject mismatches before publishing.",
      publish, `if p.opener != d.opener.revision || p.feature != d.feature.revision || p.closer != d.closer.revision {
        stay Editing(d)
      } else {
        enter Published(mix(d, slot))
      }`),
    edit("m16", "fault", "Update a previously filled sheet without copying its revised outro.",
      latest, `if saved.revision == 0 { incoming } else {
    if incoming.revision > saved.revision {
      saved with { revision: incoming.revision, seconds: incoming.seconds, intro: incoming.intro }
    } else { saved }
  }`),
  ];
}
