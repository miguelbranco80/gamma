// Consider every assignment. Rank by fewest waiting, smallest gap, then preferred table.
export function roster({ windowSeats, aisleSeats, kits, signups }, prefer = 'window') {
  let best
  for (let window = 0; window <= windowSeats; ++window) {
    for (let aisle = 0; aisle <= aisleSeats; ++aisle) {
      if (window + aisle > kits || window + aisle > signups) continue
      const waiting = signups - window - aisle
      const gap = Math.abs(window - aisle)
      const candidate = { window, aisle, waiting, gap }
      if (!best || waiting < best.waiting ||
          (waiting === best.waiting && gap < best.gap) ||
          (waiting === best.waiting && gap === best.gap && candidate[prefer] > best[prefer])) {
        best = candidate
      }
    }
  }
  const { window, aisle, waiting } = best
  return { status: waiting ? 'Waitlist' : 'Seated', window, aisle, waiting }
}

export function* groups() {
  for (let windowSeats = 0; windowSeats <= 6; ++windowSeats)
    for (let aisleSeats = 0; aisleSeats <= 6; ++aisleSeats)
      for (let kits = 0; kits <= 12; ++kits)
        for (let signups = 0; signups <= 16; ++signups)
          yield { windowSeats, aisleSeats, kits, signups }
}
