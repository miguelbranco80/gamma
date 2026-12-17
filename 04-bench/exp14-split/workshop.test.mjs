import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { applyEdit, edits } from './edits.mjs'
import { groups, roster } from './oracle.mjs'

const here = import.meta.dirname
const original = readFileSync(join(here, 'workshop.gamma'), 'utf8')
const open = { status: 'Open', window: 0, aisle: 0, waiting: 0 }
const noSend = () => assert.fail('Unexpected outgoing request')

async function build(dir, name, source) {
  const input = join(dir, name + '.gamma')
  const output = join(dir, name + '.ts')
  writeFileSync(input, source)
  execFileSync(join(here, '../../compiler/bin/gamma'), ['build', input, output])
  return import(pathToFileURL(output))
}

// Specify each changed rule independently of its Gamma expression.
function expected(name, input, base) {
  switch (name) {
    case 'original':
    case 'same-split': return base
    case 'aisle-first': return roster(input, 'aisle')
    case 'spare-kit': return roster({ ...input, kits: Math.max(0, input.kits - 1) })
    case 'ignore-kits': return roster({ ...input, kits: 12 })
    case 'drop-overflow':
      // Keep the head count but allow an extra chair at the aisle for anyone.
      return roster({ ...input, aisleSeats: 12, kits: base.window + base.aisle })
    case 'miscount': {
      const waiting = base.waiting + base.aisle
      return { ...base, waiting, status: waiting ? 'Waitlist' : 'Seated' }
    }
    case 'hide-one': return base.waiting === 1 ? { ...base, status: 'Seated' } : base
    default: assert.fail(name)
  }
}

const cases = Array.from(groups(), input => [input, roster(input)])
for (const edit of [['original', 'baseline'], ...edits]) {
  const [name, kind] = edit
  test(name, async t => {
    const dir = mkdtempSync(join(here, '.trial-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const source = kind === 'baseline' ? original : applyEdit(original, edit)
    const { workshopMachine: m, workshopViews: { v1 }, createWorkshop } = await build(dir, name, source)
    const client = createWorkshop({ db: ':memory:', externals: {} })
    let changes = 0
    try {
      assert.equal(cases.length, 10829)
      for (const [input, base] of cases) {
        const { signups, ...args } = input
        const id = JSON.stringify(input)
        const want = expected(name, input, base)
        const ctx = m.extractContext(args)
        const start = m.init(args, noSend, 0, ctx).nextState
        assert.deepEqual(v1(start), open, id)
        const event = { kind: 'Seat', payload: { signups } }
        const done = m.step(start, event, noSend, 1, ctx).nextState
        assert(m.terminalTags.has(done.tag), id)
        assert.deepEqual(v1(done), want, id)

        assert.deepEqual(v1(client.create(id, args).state), open, id)
        const reply = client.seat(id, { signups })
        assert(reply.accepted && !reply.deferred && !reply.duplicate, id)
        assert.deepEqual(v1(reply.state), want, id)
        const saved = v1(client.get(id).state)
        assert.deepEqual(saved, want, id)
        if (!isDeepStrictEqual(saved, base)) ++changes
      }
    } finally {
      await client.close()
    }
    assert.equal(changes > 0, kind === 'policy' || kind === 'bug')
    t.diagnostic(changes + ' of ' + cases.length + ' public rosters differ from the original')
  })
}

test('invalid counts roll back, a saved roster survives restart, a table swap is visible', async t => {
  const dir = mkdtempSync(join(here, '.trial-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { createWorkshop, workshopViews: { v1 } } = await build(dir, 'persist', original)
  const opts = { db: join(dir, 'class.sqlite'), externals: {} }
  const args = { windowSeats: 1, aisleSeats: 6, kits: 5 }
  const want = { status: 'Waitlist', window: 1, aisle: 4, waiting: 2 }
  assert.deepEqual(roster({ ...args, signups: 7 }), want)
  let client = createWorkshop(opts)
  try {
    for (const [field, limit] of [['windowSeats', 6], ['aisleSeats', 6], ['kits', 12]]) {
      for (const value of [-1, 2.5, limit + 1]) {
        const bad = { ...args, [field]: value }
        assert.throws(() => client.create('class', bad), { name: 'RefinementError' })
        assert.equal(client.get('class'), null)
      }
    }
    client.create('class', args)
    for (const signups of [-1, 2.5, 17]) {
      assert.throws(() => client.seat('class', { signups }), { name: 'RefinementError' })
      assert.deepEqual(v1(client.get('class').state), open)
    }
    client.seat('class', { signups: 7 })
    client.create('swapped', { ...args, windowSeats: args.aisleSeats, aisleSeats: args.windowSeats })
    client.seat('swapped', { signups: 7 })
  } finally {
    await client.close()
  }
  client = createWorkshop(opts)
  try {
    assert.deepEqual(v1(client.get('class').state), want)
    assert.deepEqual(v1(client.get('swapped').state), { ...want, window: 4, aisle: 1 })
    client.seat('class', { signups: 0 })
    assert.deepEqual(v1(client.get('class').state), want)
  } finally {
    await client.close()
  }
})
