import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { programs } from './edits.mjs'

const song = 'Été'
const pickup = 'Jo'
const shelf = 'B-12'
const order = (high, low, packs) => ({ song, high, low, packs })
const edit = (high, low) => ['edit', { high, low }]
const confirm = (high, low) => ['confirm', { high, low }]
const name = value => ['nominate', { name: value }]
const invalid = event => [...event, 'RefinementError']
const submit = (high, low) => [edit(high, low), confirm(high, low)]
const filed = (order, location = shelf) => ({ tag: 'Filed', value: { order, shelf: location } })
const lost = Symbol('lost after dispatch')

function card(status, order, pickup) {
  return { status, slip: { order, pickup }, shelf: status === 'ready' ? shelf : '' }
}

function unsent(view) {
  return { before: view, calls: [], during: [], after: view }
}

const draft = order => unsent(card('draft', order, pickup))

function printed(order, status = 'ready', first = pickup, last = first) {
  return {
    before: card('printing', order, first),
    calls: [{ order }],
    during: [card('printing', order, last)],
    after: card(status, order, last),
  }
}

const empty = order(0, 0, 0)
const onePart = order(0, 6, 1)
const split = order(1, 2, 2)
const full = order(48, 0, 8)
const histories = [
  {
    name: 'No copies selected',
    actions: [confirm(0, 0)], reply: filed(empty),
    expected: draft(empty), changes: { m15: printed(empty) },
  },
  {
    name: 'Erase both parts before the previous request arrives',
    actions: [edit(0, 6), edit(0, 0), confirm(0, 6)], reply: filed(onePart),
    expected: draft(empty),
  },
  {
    name: 'Reject malformed counts and keep the last draft',
    actions: [edit(0, 6), invalid(edit(100, 0)), invalid(edit(2, -1)), invalid(confirm(0, 6.5)), confirm(0, 6)],
    reply: filed(onePart), expected: printed(onePart),
  },
  {
    name: 'Old confirmation with the same total',
    actions: [edit(2, 1), edit(1, 2), confirm(2, 1)], reply: filed(split),
    expected: draft(split),
    changes: { m02: printed(split), m07: draft(order(1, 2, 1)) },
  },
  {
    name: 'Correct an old confirmation and keep a new pickup name',
    actions: [edit(1, 0), name('Kim'), edit(0, 6), confirm(0, 5), name(''), confirm(0, 6)],
    reply: filed(onePart), expected: printed(onePart, 'ready', 'Kim'),
    changes: { m13: printed(onePart) },
  },
  {
    name: 'Leftovers stay separate',
    actions: submit(1, 2), reply: filed(split), expected: printed(split),
    changes: { m07: printed(order(1, 2, 1), 'check') },
  },
  {
    name: 'A seventh copy needs another pack',
    actions: submit(7, 0), reply: filed(order(7, 0, 2)), expected: printed(order(7, 0, 2)),
    changes: { m03: printed(order(7, 0, 1), 'check') },
  },
  {
    name: 'Maximum order',
    actions: submit(48, 0), reply: filed(full), expected: printed(full),
    changes: { m03: printed(order(48, 0, 6), 'check'), m05: draft(empty) },
  },
  {
    name: 'One over the limit leaves an earlier order intact',
    actions: [edit(0, 6), ...submit(48, 1)], reply: filed(order(48, 1, 9)),
    expected: draft(onePart), changes: { m16: printed(order(48, 1, 9)) },
  },
  {
    name: 'Excessive edit followed by confirmation of the prior split',
    actions: [edit(0, 6), edit(99, 99), confirm(0, 6)],
    reply: filed(onePart), expected: printed(onePart),
  },
  {
    name: 'Change pickup after confirming but before dispatch',
    actions: [...submit(0, 6), name('Ray'), name('')], reply: filed(onePart),
    expected: printed(onePart, 'ready', 'Ray'),
    changes: { m04: unsent(card('printing', onePart, 'Ray')), m12: printed(onePart) },
  },
  {
    name: 'Two pickup changes and another print request during the call',
    actions: submit(0, 6), during: [name('Mac'), edit(3, 3), name(''), confirm(0, 6), name('Li')],
    reply: filed(onePart), expected: printed(onePart, 'ready', pickup, 'Li'),
    changes: { m04: printed(onePart, 'printing', pickup, 'Li'), m12: printed(onePart) },
  },
  {
    name: 'The answer wins the race',
    actions: submit(0, 6), reply: filed(onePart), after: [name('Li'), ...submit(1, 0)],
    expected: printed(onePart),
  },
  {
    name: 'Wrong song with identical numbers',
    actions: submit(0, 6), reply: filed({ ...onePart, song: 'Hiver' }),
    expected: printed(onePart, 'check'), changes: { m10: printed(onePart) },
  },
  {
    name: 'Wrong part with identical total and packs',
    actions: submit(0, 6), reply: filed(order(6, 0, 1)), expected: printed(onePart, 'check'),
  },
  {
    name: 'Wrong pack count',
    actions: submit(0, 6), reply: filed(order(0, 6, 2)), expected: printed(onePart, 'check'),
  },
  {
    name: 'Blank shelf',
    actions: submit(0, 6), reply: filed(onePart, ''), expected: printed(onePart, 'check'),
  },
  {
    name: 'Refusal',
    actions: submit(0, 6), reply: { tag: 'Refused' }, expected: printed(onePart, 'declined'),
    changes: { m08: printed(onePart, 'draft') },
  },
  {
    name: 'Room timeout',
    actions: submit(0, 6), reply: { tag: 'TimedOut' }, expected: printed(onePart, 'check'),
    changes: { m09: printed(onePart, 'declined') },
  },
  {
    name: 'Recover a dispatched write with no answer',
    actions: submit(0, 6), reply: lost, expected: printed(onePart, 'check'),
    changes: { m09: printed(onePart, 'declined') },
  },
]

async function runHistory({ createCounter, counterViews }, db, history) {
  const id = history.name
  const calls = []
  const during = []
  const view = () => counterViews.v1(client.get(id).state)
  function act(events = []) {
    for (const [method, input, error] of events) {
      if (error) {
        const prior = client.get(id)
        assert.throws(() => client[method](id, input), { name: error })
        assert.deepEqual(client.get(id), prior)
      } else {
        client[method](id, input)
      }
    }
  }
  const Room = {
    async print(request) {
      calls.push(structuredClone(request))
      act(history.during)
      during.push(view())
      if (history.reply === lost) throw new Error('Connection dropped')
      return structuredClone(history.reply)
    },
  }
  const open = () => createCounter({ db, externals: { Room } })
  let client = open()
  try {
    client.create(id, { song, pickup })
    assert.deepEqual(view(), card('draft', empty, pickup))
    act(history.actions)
    const before = view()
    if (history.reply === lost) {
      await assert.rejects(client.runner.pump(id), /Connection dropped/)
      await client.close()
      client = open()
      assert.deepEqual(view(), before)
    }
    await client.runner.pumpUntilQuiescent(id, 3)
    const after = view()
    act(history.after)
    await client.close()
    client = open()
    await client.runner.pump(id)
    assert.deepEqual(view(), after, id)
    return { before, calls, during, after }
  } finally {
    await client.close()
  }
}

const here = import.meta.dirname
const gamma = resolve(here, '../../compiler/bin/gamma')
const work = mkdtempSync(join(here, '.counter-'))
after(() => rmSync(work, { recursive: true, force: true }))
const variants = programs(readFileSync(join(here, 'original.gamma'), 'utf8'))
const originals = new Map()
assert.equal(new Set(variants.map(v => v.source)).size, 17)
assert.deepEqual(variants.map(v => v.id), [
  'original', ...Array.from({ length: 16 }, (_, i) => 'm' + String(i + 1).padStart(2, '0')),
])
assert.deepEqual(variants.map(v => v.kind).sort(), [
  ...Array(4).fill('control'), ...Array(8).fill('fault'), 'original', ...Array(4).fill('policy'),
])

for (const { id, kind, source } of variants) {
  test(`${id} over ${histories.length} SQLite histories`, async () => {
    const path = join(work, id)
    writeFileSync(path + '.gamma', source)
    execFileSync(gamma, ['check', path + '.gamma'])
    execFileSync(gamma, ['build', path + '.gamma', path + '.ts', '--local'])
    const app = await import(pathToFileURL(path + '.ts'))
    let changed = false
    for (const h of histories) {
      const actual = await runHistory(app, path + '.sqlite', h)
      assert.deepEqual(actual, h.changes?.[id] ?? h.expected, h.name)
      if (kind === 'original') originals.set(h.name, actual)
      const baseline = originals.get(h.name)
      if (kind === 'control') assert.deepEqual(actual, baseline, h.name)
      if (!isDeepStrictEqual(actual.after, baseline.after)) changed = true
    }
    assert.equal(changed, kind === 'fault' || kind === 'policy')
  })
}
