import { readFileSync } from 'node:fs';

const original = readFileSync(new URL('./app.gamma', import.meta.url), 'utf8');

function edit(...edits) {
  return edits.reduce((text, [from, to]) => {
    if (text.split(from).length !== 2) throw new Error(`Ambiguous edit: ${from}`);
    return text.replace(from, () => to);
  }, original);
}

const skip = 'e.bin != bin || e.badge == first.badge';
const post = 'send Inventory.post(sheet, bin, first.units, timeout: 2s)';
const dispute = 'else if e.units != first.units { enter Review }';

export const variants = [
  { id: 'original', source: original, group: 'control', expected: null },
  {
    id: 'second-reading', group: 'control', expected: null,
    source: edit(
      [post, 'send Inventory.post(sheet, e.bin, e.units, timeout: 2s)'],
      ['enter Posting(first.units)', 'enter Posting(e.units)'],
    ),
  },
  {
    id: 'deadline-first', group: 'control', expected: null,
    source: edit(['now >= first.deadline', 'first.deadline <= now']),
  },
  {
    id: 'scanner-filter', group: 'control', expected: null,
    source: edit(
      ['states v1', `fn skip_scan(target: String, seen: String, location: String, badge: String) -> Bool {
  target != location || seen == badge
}

states v1`],
      [skip, 'skip_scan(bin, first.badge, e.bin, e.badge)'],
    ),
  },
  {
    id: 'page-lead', group: 'change', expected: null,
    source: edit(
      ['external Inventory {', 'external Inventory {\n  emit recount(sheet: String, bin: String)'],
      [dispute, `else if e.units != first.units {
        emit Inventory.recount(sheet, bin)
        enter Review
      }`],
    ),
  },
  {
    id: 'shared-scanner', group: 'fault', expected: 'cross-bin',
    source: edit([skip, 'e.badge == first.badge']),
  },
  {
    id: 'repeat-scan', group: 'fault', expected: 'single-badge',
    source: edit([skip, 'e.bin != bin']),
  },
  {
    id: 'one-sided', group: 'fault', expected: 'disputed-quantity',
    source: edit(['e.units != first.units', 'e.units > first.units']),
  },
  {
    id: 'inclusive', group: 'fault', expected: 'expired-reading',
    source: edit(['now >= first.deadline', 'now > first.deadline']),
  },
  {
    id: 'parameter-order', group: 'fault', expected: 'misaddressed-post',
    source: edit([post, 'send Inventory.post(bin, sheet, first.units, timeout: 2s)']),
  },
  {
    id: 'late-stop', group: 'fault', expected: 'approval-cancelled',
    source: edit(['ignore Cancel', 'on Cancel => { enter Cancelled }']),
  },
  {
    id: 'resend', group: 'fault', expected: 'duplicate-post',
    source: edit(['on Inventory.post::{TimedOut | UncertainCrash} => { enter Review }',
      `on Inventory.post::{TimedOut | UncertainCrash} => {
      send Inventory.post(sheet, bin, units, timeout: 2s)
      enter Posting(units)
    }`]),
  },
  {
    id: 'negative-ack', group: 'fault', expected: 'unbacked-receipt',
    source: edit(['on Inventory.post::Rejected => { enter Review }',
      'on Inventory.post::Rejected => { enter Recorded(units) }']),
  },
];
