// Keep the answer key and edits separate from the exported source bundle.
// Every non-equivalent edit names a required failing owner scenario.
function edit(source, before, after) {
  if (source.split(before).length !== 2) throw new Error("Expected one occurrence of " + before);
  return source.replace(before, () => after);
}

function extractLatest(source) {
  const helper = `fn latest(current: Tally, report: Tally) -> Tally {
  if report.revision > current.revision { report } else { current }
}

`;
  let next = edit(source, "event {", helper + "event {");
  for (const input of ["phone", "text"]) {
    next = edit(next,
      `if now < v.bell && e.report.revision > v.${input}.revision {
        stay Voting(v with { ${input}: e.report })`,
      `if now < v.bell {
        stay Voting(v with { ${input}: latest(v.${input}, e.report) })`);
  }
  return next;
}

export function candidates(original, host) {
  const change = (before, after) => edit(original, before, after);
  const cases = [
    ["m01", "mistake", "channels", "Compare text revision to phone",
      change("revision > v.text.revision", "revision > v.phone.revision")],
    ["m02", "challenger", "tie", "Give ties to the challenger",
      change("if away > home", "if away >= home")],
    ["m03", "mistake", "late-write", "Book again on missing receipt",
      change("find::Missing => { enter Investigate }",
        "find::Missing => { send Playlist.book(pick, timeout: 5s) enter Booking(pick) }")],
    ["m04", "refactor", null, "Share latest-report selection", extractLatest(original)],
    ["m05", "mistake", "late-withdraw", "Accept withdrawal at the bell",
      change("if now < v.bell { enter Withdrawn", "if now <= v.bell { enter Withdrawn")],
    ["m06", "mistake", "overlap", "Say Booked while waiting",
      change('Booking => Board { phase: "Booking"', 'Booking => Board { phase: "Booked"')],
    ["m07", "mistake", "lost-booking", "Look up by slot after uncertainty",
      change("UncertainCrash} => {\n      send Playlist.find(poll",
        "UncertainCrash} => {\n      send Playlist.find(slot")],
    ["m08", "mistake", "split", "Use the wrong column of the text report",
      change("v.phone.challenger + v.text.challenger", "v.phone.challenger + v.text.defender")],
    ["m09", "refactor", null, "Put the incumbent branch first",
      change("if away > home { challenger } else { defender }",
        "if home >= away { defender } else { challenger }")],
    ["m10", "mistake", "correction", "Restart the timer on a phone correction",
      change("stay Voting(v with { phone:", "enter Voting(v with { phone:")],
    ["m11", "mistake", "split", "Send challenger votes as turnout",
      change("turnout: votes", "turnout: away")],
    ["m12", "ten", "five", "Require ten votes",
      change("if votes >= 5", "if votes >= 10")],
    ["m13", "refactor", null, "Sum turnout by channel",
      change("let votes = home + away",
        "let votes = (v.phone.defender + v.phone.challenger) + (v.text.defender + v.text.challenger)")],
    ["m14", "mistake", "repeat", "Accept a repeat phone revision",
      change("revision > v.phone.revision", "revision >= v.phone.revision")],
    ["m15", "mistake", "crossed-find-slot", "Reconcile by song alone",
      change("find::Found(r) => {\n      if r == pick", "find::Found(r) => {\n      if r.song == pick.song")],
    ["m16", "mistake", "lost-refusal", "Escalate a recorded refusal",
      change("find::Refused => { enter Taken }", "find::Refused => { enter Investigate }")],
    ["h01", "host", "five", "Write the poll code into the song column", original,
      edit(host, "pick.slot, pick.song, pick.turnout", "pick.slot, pick.poll, pick.turnout")],
    ["h02", "host", "lost-refusal", "Hide refusals from receipt lookup", original,
      edit(host, "WHERE poll = ?", "WHERE poll = ? AND accepted = 1")],
  ];
  return cases.map(([id, kind, witness, description, source, adapter = host]) =>
    ({ id, kind, witness, description, source, adapter }));
}
