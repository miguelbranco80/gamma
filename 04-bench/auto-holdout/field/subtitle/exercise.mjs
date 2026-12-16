import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { createRunner, SqliteGammaStore } from '@gamma/runtime'

const dir = process.argv[2]
assert(dir, 'Usage: node exercise.mjs NEW_DIR')
const gamma = process.env.GAMMA ?? resolve('compiler/bin/gamma')
assert(isAbsolute(gamma), 'Set GAMMA to an absolute path.')
const runtime = pathToFileURL(resolve('runtime/src/index.ts')).href

async function build(id) {
  const src = join(dir, id + '.gamma')
  const ts = join(dir, randomUUID() + '.ts')
  execFileSync(gamma, ['check', src])
  execFileSync(gamma, ['build', src, ts, '--runtime-import', runtime])
  try {
    return await import(pathToFileURL(ts).href)
  } finally {
    unlinkSync(ts)
  }
}

const job = { cut: 'épisode:7/edit-B', english: 'dub-EN', french: 'dub-en' }
const read = lane => 'Catalog.locate.' + lane
const write = 'Feed.attach'
const receipt = 'feed/07:Rêve'
const confirmed = { tag: 'Published', value: receipt }
const live = 'live ' + receipt
const cue = (lane, at, changes) => ({
  tag: 'Found', value: { cut: job.cut, file: job[lane], at, ...changes },
})

// One real store per scenario. Keep the adapters open until the script
// supplies each answer. A tick lets SQLite commit before we read the view.
async function exercise({ captionsMachine, captionsViews }, example) {
  const start = 1760000000000
  let time = start
  const store = new SqliteGammaStore({
    dbPath: ':memory:', bootId: 'studio', nowMs: () => time, leaseDurationMs: 250,
  })
  const calls = []
  const sweeps = []
  const lost = new Error('transport disconnected after receiving the request')
  let disconnects = 0
  const runner = createRunner(captionsMachine, store, {
    execEmit() { assert.fail('Unexpected notification') },
    execSend(claim) {
      const pending = Promise.withResolvers()
      calls.push({ ...pending, claim, answered: false })
      return pending.promise
    },
  })
  const id = 'episode-preview'
  const status = expected => assert.equal(captionsViews.v1(runner.getState(id).state), expected)
  function at(ms) {
    assert(start + ms >= time)
    time = start + ms
  }
  async function pump() {
    const sweep = runner.pump(id).catch(error => {
      if (error !== lost) throw error
      disconnects++
    })
    sweeps.push(sweep)
    await tick()
  }
  async function answer(route, reply) {
    const call = calls.find(c => c.claim.kind === route && !c.answered)
    assert(call, 'No open request on ' + route)
    call.answered = true
    if (reply === lost) call.reject(lost)
    else call.resolve(reply)
    await tick()
  }
  function requests() {
    return calls.map(({ claim }) => ({
      kind: claim.kind, payload: claim.payload, readonly: claim.readonly, timeout: claim.timeoutMs,
    }))
  }
  const locate = lane => ({
    kind: read(lane), payload: { cut: job.cut, file: job[lane] }, readonly: true, timeout: 8000,
  })
  async function check() {
    status('checking')
    await pump()
    assert.deepEqual(requests().sort((a, b) => a.kind.localeCompare(b.kind)),
      [locate('english'), locate('french')])
  }
  async function attach(shift) {
    status('queued')
    const previous = calls.length
    await pump()
    assert.equal(calls.length, previous + 1)
    assert.deepEqual(requests().at(-1),
      { kind: write, payload: { ...job, shift }, readonly: false, timeout: 4000 })
    status('queued')
  }
  async function finish(label) {
    status(label)
    const previous = calls.length
    time += 60000
    await pump()
    assert.equal(calls.length, previous, 'New request after completion')
    status(label)
    assert.equal(runner.wake(id).kind, 'Blocked')
  }
  const withdraw = () => runner.dispatch(id, { kind: 'Withdraw', eventId: 'producer:1' })
  const found = (lane, position) => answer(read(lane), cue(lane, position))
  const publish = async (shift, reply = confirmed, label = live) => {
    await attach(shift)
    await answer(write, reply)
    await finish(label)
  }
  try {
    runner.create(id, example.duplicate ? { ...job, french: job.english } : job)
    await example.run({
      at, check, found, pump, answer, attach, finish, publish, withdraw, status, lost,
      calls, requests, locate,
    })
    assert.equal(disconnects, example.disconnect ? 1 : 0)
    assert(calls.every(c => c.answered), 'Unexpected outstanding request')
  } finally {
    for (const c of calls) if (!c.answered) c.resolve({ tag: 'TimedOut' })
    try { await Promise.all(sweeps) } finally { store.close() }
  }
}

function examples({ cutoff = 12000, shorterAdvance = false } = {}) {
  const tests = []
  const add = (name, run, options) => tests.push({ name, run, ...options })
  add('duplicate file', async d => {
    await d.finish('held')
    assert.equal(d.calls.length, 0)
  }, { duplicate: true })

  add('withdraw before dispatch', async d => {
    d.withdraw()
    await d.finish('withdrawn')
    assert.equal(d.calls.length, 0)
  })
  add('late worker', async d => {
    d.at(cutoff)
    await d.pump()
    await d.finish('held')
    assert.equal(d.calls.length, 0)
  })
  add('withdraw before overdue alarm runs', async d => {
    d.at(cutoff + 1)
    d.withdraw()
    await d.finish('withdrawn')
    assert.equal(d.calls.length, 0)
  })

  for (const [first, second] of [['english', 'french'], ['french', 'english']]) {
    const test = (name, run, options) => add(first + ' first / ' + name, run, options)
    const good = async (d, en = 1630, fr = 1700, secondAt = 6000) => {
      const positions = { english: en, french: fr }
      d.at(5000)
      await d.check()
      await d.found(first, positions[first])
      d.status('checking')
      d.at(secondAt)
      await d.found(second, positions[second])
    }
    // Signed corrections are examples supplied by hand. null means hold.
    for (const [en, fr, shift] of [
      [1630, 1700, -70], [1820, 1700, 120], [1821, 1700, null],
      [1579, 1700, null], [1580, 1700, shorterAdvance ? null : -120],
      [1619, 1700, shorterAdvance ? null : -81], [1620, 1700, -80],
      [0, 0, 0], [0, 1, -1], [86400000, 0, null], [0, 86400000, null],
      [86400000, 86399999, 1],
    ]) test(`cues ${en},${fr}`, async d => {
      await good(d, en, fr)
      if (shift === null) await d.finish('held')
      else await d.publish(shift)
    })

    for (const lane of [first, second]) {
      const sibling = lane === first ? second : first
      for (const [reason, reply] of [
        ['old cut', cue(lane, 1700, { cut: 'épisode:7/edit-A' })],
        ['crossed file', cue(lane, 1700, { file: job[sibling] })],
        ['missing', { tag: 'Missing' }], ['timeout', { tag: 'TimedOut' }],
      ]) test(lane + ' ' + reason, async d => {
        await d.check()
        if (lane === second) await d.found(first, 1700)
        await d.answer(read(lane), reply)
        d.status('held')
        if (lane === first) await d.found(second, 1700)
        await d.finish('held')
      })
    }

    for (const ms of [9999, 10000, 11999, 12000, 12001]) {
      test('last cue at ' + ms, async d => {
        await good(d, 1630, 1700, ms)
        if (ms < cutoff) await d.publish(-70)
        else await d.finish('held')
      })
      test('feed starts at ' + ms, async d => {
        await good(d)
        d.status('queued')
        d.at(ms)
        if (ms < cutoff) await d.publish(-70)
        else {
          await d.pump()
          assert.equal(d.calls.length, 2, 'Feed called at or after cutoff')
          await d.finish('held')
        }
      })
    }

    test('first cue at cutoff without a pump', async d => {
      d.at(5000)
      await d.check()
      d.at(cutoff)
      await d.found(first, 1700)
      d.status('held')
      await d.found(second, 1700)
      await d.finish('held')
    })
    test('alarm with a sibling outstanding', async d => {
      d.at(5000)
      await d.check()
      d.at(6000)
      await d.found(first, 1700)
      d.at(cutoff - 1)
      await d.pump()
      d.status('checking')
      d.at(cutoff)
      await d.pump()
      d.status('held')
      await d.found(second, 1700)
      await d.finish('held')
    })
    test('withdraw after one cue', async d => {
      await d.check()
      await d.found(first, 1700)
      d.withdraw()
      await d.found(second, 1700)
      await d.finish('withdrawn')
    })
    test('withdraw while queued', async d => {
      await good(d)
      d.withdraw()
      await d.publish(-70)
    })
    test('withdraw in flight and confirm late', async d => {
      await good(d)
      d.at(cutoff - 1)
      await d.attach(-70)
      d.withdraw()
      d.status('queued')
      d.at(cutoff + 500)
      await d.answer(write, confirmed)
      await d.finish(live)
    })
    test('retry one disconnected read', async d => {
      await d.check()
      await d.found(first, 1700)
      await d.answer(read(second), d.lost)
      d.at(300)
      await d.pump()
      assert.equal(d.calls.length, 3)
      assert.deepEqual(d.requests()[2], d.locate(second))
      await d.found(second, 1700)
      await d.publish(0)
    }, { disconnect: true })
    test('lost feed answer', async d => {
      await good(d)
      await d.attach(-70)
      await d.answer(write, d.lost)
      d.at(6300)
      await d.pump()
      assert.equal(d.calls.length, 3, 'Repeated a possibly committed update')
      await d.finish('audit')
    }, { disconnect: true })
    for (const [tag, label] of [['Refused', 'held'], ['TimedOut', 'audit']]) {
      test('feed ' + tag, async d => {
        await good(d)
        await d.publish(-70, { tag }, label)
      })
    }
  }
  return tests
}

async function run(program, tests) {
  const failures = []
  for (const example of tests) {
    try { await exercise(program, example) }
    catch (error) {
      if (!(error instanceof assert.AssertionError)) throw error
      failures.push({ example: example.name, difference: error.message })
    }
  }
  return failures
}

const scenarios = examples()
const changes = { s04: { cutoff: 10000 }, s11: { shorterAdvance: true } }
const results = []
for (const { id, kind } of JSON.parse(readFileSync(join(dir, 'cases.json')))) {
  const program = await build(id)
  const failures = await run(program, scenarios)
  const revised = changes[id] ? await run(program, examples(changes[id])) : []
  const expectsDifference = kind === 'fault' || kind === 'intentional'
  const ok = expectsDifference === (failures.length > 0) && revised.length === 0
  results.push({ id, kind, total: scenarios.length, failures, revised, ok })
  console.log(id, kind, failures.length + '/' + scenarios.length, failures[0]?.example ?? 'agrees',
    changes[id] ? 'revised failures=' + revised.length : '', ok ? '' : 'UNEXPECTED')
  if (!ok) process.exitCode = 1
}
writeFileSync(join(dir, 'truth.json'), JSON.stringify(results, null, 2) + '\n')
