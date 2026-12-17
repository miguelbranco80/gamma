const receipt = `if r.order == s.order && r.shelf != "" {
        enter Finished(Card { status: "ready", slip: s, shelf: r.shelf })
      } else {
        enter Finished(Card { status: "check", slip: s, shelf: "" })
      }`

function nominate(state) {
  return `if n.name != "" { stay ${state}(s with { pickup: n.name }) }
      else { stay ${state}(s) }`
}

const edits = [
  ['control', 'Test the sum in reverse order against the first excluded total.',
    ['e.high + e.low <= 48', 'e.low + e.high < 49']],
  ['fault', 'Approve an old split when just the total still matches.',
    ['c.high == s.order.high && c.low == s.order.low', 'c.high + c.low == s.order.high + s.order.low']],
  ['policy', 'Use larger packs that fit eight copies.',
    ['(copies + 5) / 6', '(copies + 7) / 8']],
  ['fault', 'Reenter the waiting state on a pickup change and lose the outstanding answer.',
    ['stay Printing(s with', 'enter Printing(s with']],
  ['fault', 'Reject an order that fits exactly at the limit.',
    ['e.high + e.low <= 48', 'e.high + e.low < 48']],
  ['control', 'Handle invalid receipts before good ones.',
    [receipt, `if r.order != s.order || r.shelf == "" {
        enter Finished(Card { status: "check", slip: s, shelf: "" })
      } else {
        enter Finished(Card { status: "ready", slip: s, shelf: r.shelf })
      }`]],
  ['fault', 'Count packs as though the parts could share space.',
    ['packs(e.high) + packs(e.low)', 'packs(e.high + e.low)']],
  ['policy', 'Reopen refused orders so singers can try again.',
    ['enter Finished(Card { status: "declined", slip: s, shelf: "" })', 'enter Draft(s)']],
  ['fault', 'Treat a lost answer as an explicit refusal.',
    ['on Room.print::{TimedOut | UncertainCrash} => {\n      enter Finished(Card { status: "check"',
     'on Room.print::{TimedOut | UncertainCrash} => {\n      enter Finished(Card { status: "declined"']],
  ['fault', 'Compare the printed quantities but overlook the song.',
    ['r.order == s.order', 'r.order.high == s.order.high && r.order.low == s.order.low && r.order.packs == s.order.packs']],
  ['control', 'Check each saved count for a nonempty matching order.',
    ['current && c.high + c.low > 0', 'current && (s.order.high > 0 || s.order.low > 0)']],
  ['policy', 'Close pickup changes when the order goes to print.',
    [`on Nominate(n) => {
      ${nominate('Printing')}
    }`, 'ignore Nominate']],
  ['fault', 'Rebuild an edited slip with the initial pickup name.',
    ['stay Draft(s with { order: revised })', 'stay Draft(Slip { order: revised, pickup: pickup })']],
  ['control', 'Share the pickup change between draft and printing.',
    ['event {', `fn named(s: Slip, name: String) -> Slip {
  if name == "" { s } else { s with { pickup: name } }
}

event {`],
    [nominate('Draft'), 'stay Draft(named(s, n.name))'],
    [nominate('Printing'), 'stay Printing(named(s, n.name))']],
  ['fault', 'Allow confirmation before anyone orders a copy.',
    ['current && c.high + c.low > 0', 'current']],
  ['policy', 'Raise the order limit to sixty copies.',
    ['e.high + e.low <= 48', 'e.high + e.low <= 60']],
]

export function programs(source) {
  return [{ id: 'original', kind: 'original', source }, ...edits.map(([kind, description, ...changes], index) => {
    const id = 'm' + String(index + 1).padStart(2, '0')
    let next = source
    for (const [before, after] of changes) {
      if (next.split(before).length !== 2) throw new Error(`Expected one edit site in ${id}`)
      next = next.replace(before, after)
    }
    return { id, kind, source: next, description }
  })]
}
