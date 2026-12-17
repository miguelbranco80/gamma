// Each candidate starts from the original and changes exactly one expression.
export const edits = [
  ['aisle-first', 'policy', 'seated / 2', '(seated + 1) / 2'],
  ['spare-kit', 'policy', 'aisleSeats, kits)', 'aisleSeats, if kits > 0 { kits - 1 } else { 0 })'],
  ['ignore-kits', 'bug', 'fewer(windowSeats + aisleSeats, kits)', 'windowSeats + aisleSeats'],
  ['drop-overflow', 'bug', 'fewer(aisleSeats, aisleGoal)', 'aisleGoal'],
  ['miscount', 'bug', 'group.signups - seated', 'group.signups - window'],
  ['hide-one', 'bug', 'waiting == 0', 'waiting <= 1'],
  ['same-split', 'equivalent', 'seated / 2', 'seated - ((seated + 1) / 2)'],
]

export function applyEdit(source, [, , before, after]) {
  if (source.split(before).length !== 2) throw new Error('Expected one occurrence of ' + before)
  return source.replace(before, after)
}
