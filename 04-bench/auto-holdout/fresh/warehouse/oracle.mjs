import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual as equal } from 'node:util';
import { SqliteGammaStore } from '@gamma/runtime';

const bin = 'F-17';
const scan = (badge, units = 18, location = bin) => ({ badge, units, bin: location });
const a = scan('LE7');
const b = scan('NO4');
const adjacent = scan('NO4', 18, 'F-71');

// Each row fixes the inputs, pre-pump view, eventual view and recipient behavior.
// Numbers advance the warehouse clock without running the timer queue.
const schedules = [
  ['adjacent aisle first', [adjacent], 'Open'],
  ['adjacent aisle second', [a, adjacent], 'Counting'],
  ['one person twice', [a, a], 'Counting'],
  ['count discrepancy', [a, scan('NO4', 17)], 'Review'],
  ['another bin', [scan('LE7', 25, 'F-71'), scan('NO4', 25, 'F-71')], 'Posting', 'Recorded', 'accept', 'F-71'],
  ['zero on shelf', [scan('LE7', 0), scan('NO4', 0)], 'Posting', 'Recorded'],
  ['last millisecond', [a, 299999, b, 30000], 'Posting', 'Recorded'],
  ['clock beats timer', [a, 300000, b], 'Review'],
  ['idle scanner', [a, 299999, a, 1], 'Counting', 'Review'],
  ['stop before scan', ['cancel', a, b], 'Cancelled'],
  ['stop before match', [a, 'cancel', b], 'Cancelled'],
  ['stop after match', [a, b, 'cancel'], 'Posting', 'Recorded'],
  ['stop during call', [a, b], 'Posting', 'Recorded', 'stop'],
  ['fresh process', [a, 'restart', b], 'Posting', 'Recorded'],
  ['closed sheet', [a, b], 'Posting', 'Review', 'reject'],
  ['request lost', [a, b], 'Posting', 'Review', 'lost'],
  ['answer lost', [a, b], 'Posting', 'Review', 'silent'],
  ['crash after commit', [a, b], 'Posting', 'Review', 'crash'],
];

function judge({ order, scans, calls, rows, alerts, before, after, queued, final, service }) {
  const here = scans.filter(s => s.bin === order.bin);
  const first = here[0];
  const other = here.find(s => s.badge !== first.badge);
  const authorized = { ...order, units: first?.units };

  if (calls.length > 1 || rows.length > 1) return 'duplicate-post';
  if (calls.length) {
    if (here.length < 2) return 'cross-bin';
    if (!other) return 'single-badge';
    if (other.units !== first.units) return 'disputed-quantity';
    if (other.at - first.at >= 300000) return 'expired-reading';
    if (!equal(calls[0], authorized)) return 'misaddressed-post';
  }
  if (alerts.length && (alerts.length !== 1 || !other || other.units === first.units ||
    !equal(alerts[0], order))) return 'invalid-recount';
  if (after.status === 'Recorded' && !equal(rows, [authorized])) return 'unbacked-receipt';
  if (queued === 'Posting' && after.status === 'Cancelled') return 'approval-cancelled';

  const shouldSend = queued === 'Posting';
  const committed = shouldSend && service !== 'reject' && service !== 'lost';
  if (calls.length !== Number(shouldSend)) return 'wrong-post-count';
  if (!equal(rows, committed ? [authorized] : [])) return 'wrong-journal';
  const none = { tag: 'None' };
  if (!equal(before, { status: queued, posted: none })) return 'queue-view';
  const posted = final === 'Recorded' ? { tag: 'Some', value: first.units } : none;
  if (!equal(after, { status: final, posted })) return 'public-result';
  return null;
}

async function run(mod, root, sequence, [schedule, actions, queued, final = queued, service = 'accept', target = bin]) {
  const id = 'ticket-' + sequence;
  const order = { sheet: 'CC-' + (301 + sequence), bin: target };
  const calls = [], alerts = [], scans = [];
  const crash = new Error('Connection lost after inventory commit');
  const ledger = join(root, 'inventory.sqlite');
  let store, client, boot = 0, now = 1000000 * sequence;

  const Inventory = {
    recount(info) { alerts.push(info); },
    async post(request) {
      calls.push(request);
      // A subsequent request is an ordinary new append, even after a lost reply.
      const response = calls.length === 1 ? service : 'accept';
      if (response === 'reject') return { tag: 'Rejected' };
      if (response === 'lost') return { tag: 'TimedOut' };
      const db = new DatabaseSync(ledger);
      try {
        db.prepare('INSERT INTO entries VALUES (?, ?, ?, ?)')
          .run(id, request.sheet, request.bin, request.units);
      } finally {
        db.close();
      }
      if (response === 'crash') throw crash;
      if (response === 'stop') client.cancel(id);
      return { tag: response === 'silent' ? 'TimedOut' : 'Accepted' };
    },
  };

  function open() {
    store = new SqliteGammaStore({
      dbPath: join(root, 'workflow.sqlite'), bootId: id + '-' + (++boot), nowMs: () => now,
    });
    client = mod.createStocktake({ db: store, externals: { Inventory } });
  }
  async function close() {
    await client.close();
    store.close();
  }

  open();
  try {
    client.create(id, { ...order });
    for (const step of actions) {
      if (typeof step === 'number') now += step;
      else if (step === 'cancel') client.cancel(id);
      else if (step === 'restart') { await close(); open(); }
      else {
        scans.push({ ...step, at: now });
        client.count(id, { ...step });
      }
    }
    const before = mod.stocktakeViews.v1(client.get(id).state);
    try { await client.runner.pump(id); }
    catch (error) { if (error !== crash) throw error; }
    if (service === 'crash') { await close(); open(); }
    await client.runner.pumpUntilQuiescent(id, 3);
    const after = mod.stocktakeViews.v1(client.get(id).state);
    const db = new DatabaseSync(ledger, { readOnly: true });
    let rows;
    try {
      rows = db.prepare('SELECT sheet, bin, units FROM entries WHERE ticket = ? ORDER BY rowid')
        .all(id).map(row => ({ ...row }));
    } finally {
      db.close();
    }

    const issue = judge({ order, scans, calls, rows, alerts, before, after, queued, final, service });
    return {
      schedule, issue, before: before.status, after: after.status,
      posted: after.posted.value ?? null, attempts: calls.length, rows, alerts: alerts.length,
    };
  } finally {
    await close();
  }
}

export async function replay(mod, dir) {
  mkdirSync(dir, { recursive: true });
  const root = mkdtempSync(join(dir, 'stocktake-'));
  const db = new DatabaseSync(join(root, 'inventory.sqlite'));
  try { db.exec('CREATE TABLE entries (ticket TEXT, sheet TEXT, bin TEXT, units INTEGER)'); }
  finally { db.close(); }

  const results = [];
  for (const [i, plan] of schedules.entries()) results.push(await run(mod, root, i + 1, plan));
  return results;
}
