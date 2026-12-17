import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SqliteGammaStore } from '@gamma/runtime'

export function openDesk({ root, boot, now, api, answer }) {
  const dbPath = join(root, 'desk.sqlite')
  const store = new SqliteGammaStore({
    dbPath, bootId: boot, nowMs: now, exclusiveRecovery: true, enforceClockOrder: true
  })
  const board = new DatabaseSync(join(root, 'board.sqlite'))
  board.exec('CREATE TABLE IF NOT EXISTS calls (heat TEXT, bib TEXT, attempt INT, millis INT, outcome TEXT)')
  const Board = {
    async post({ score }) {
      const wire = structuredClone(score)
      const outcome = answer === 'refuse' ? 'refused' : 'stored'
      board.prepare('INSERT INTO calls VALUES (?, ?, ?, ?, ?)').run(
        wire.heat, wire.bib, wire.attempt, wire.millis, outcome
      )
      if (answer === 'crash') process.exit(79) // Separate worker, after durable board commit.
      if (answer === 'refuse') return { tag: 'Refused' }
      if (answer === 'timeout') return { tag: 'TimedOut' }
      return { tag: 'Saved', value: { ...wire, ...answer } }
    }
  }
  const client = api.createRally({ db: store, externals: { Board } })
  return {
    client,
    calls: () => board.prepare('SELECT * FROM calls ORDER BY rowid').all().map(r => ({ ...r })),
    async close() {
      try { await client.close() }
      finally { store.close(); board.close() }
    }
  }
}
