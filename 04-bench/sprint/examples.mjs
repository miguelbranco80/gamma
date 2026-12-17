import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RefinementError } from '@gamma/runtime'

const id = 'desk-83'
const entry = { heat: 'E-5', bib: 'R17' }
const start = 1893456000000
const worker = fileURLToPath(new URL('interrupt.mjs', import.meta.url))
const run = ([elapsed, misses]) => ({ elapsed, misses })

// Times, attempt numbers and board results are literal examples, independent of the scorer.
const examples = [
  { name: 'lower total despite slower clock', first: [41904, 2], second: [45988, 0], score: [2, 45988] },
  { name: 'faster clock loses on penalties', first: [48009, 0], second: [45900, 1], score: [1, 48009] },
  { name: 'tied total with fewer misses', first: [39502, 2], second: [42002, 1], score: [2, 44502] },
  { name: 'tied total with more misses', first: [47010, 1], second: [44510, 2], score: [1, 49510] },
  { name: 'exact tie keeps first run', first: [22179, 1], second: [22179, 1], score: [1, 24679] },
  { name: 'last eligible millisecond', first: [50000, 1], at: 89999, second: [47101, 1], score: [2, 49601] },
  { name: 'report races alarm at cutoff', first: [50000, 1], at: 90000, second: [47101, 1], score: [1, 52500] },
  { name: 'overdue report before alarm', first: [50000, 1], at: 94000, second: [47101, 1], score: [1, 52500] },
  { name: 'bounds inclusive on both attempts', first: [600000, 20], second: [1, 0], score: [2, 1] },
  { name: 'one millisecond decides', first: [23777, 0], second: [21276, 1], score: [2, 23776] },
  { name: 'alarm alone at upper limits', first: [600000, 20], alarm: true, score: [1, 650000] },
  { name: 'other bib cannot postpone alarm', first: [24001, 2], foreign: { bib: 'R19' }, alarm: true, score: [1, 29001] },
  { name: 'other heat before restart', first: [36776, 1], foreign: { heat: 'E-4' }, reboot: 'waiting', alarm: true, score: [1, 39276] },
  { name: 'unrelated report then real second run', first: [42700, 2], foreign: { heat: 'E-3', bib: 'R18' }, second: [43001, 1], score: [2, 45501] },
  { name: 'new worker accepts timely second run', first: [41212, 1], reboot: 'waiting', second: [43071, 0], score: [2, 43071] },
  { name: 'queued score survives restart', first: [39200, 1], second: [37123, 1], score: [2, 39623], reboot: 'queued' },
  { name: 'already posted at restart', first: [45023, 0], second: [44567, 1], score: [1, 45023], reboot: 'finished' },
  { name: 'reply lost at board commit', first: [36000, 1], second: [34010, 0], score: [2, 34010], reboot: 'crash', result: 'Check desk' },
  { name: 'rejected before storage', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: 'refuse', result: 'Rejected', outcome: 'refused' },
  { name: 'timeout despite storage', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: 'timeout', result: 'Check desk' },
  { name: 'receipt for other heat', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: { heat: 'E-4' }, result: 'Check desk' },
  { name: 'receipt for other bib', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: { bib: 'R71' }, result: 'Check desk' },
  { name: 'receipt for wrong run', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: { attempt: 1 }, result: 'Check desk' },
  { name: 'receipt rounded down', first: [47123, 2], second: [42222, 1], score: [2, 44722], answer: { millis: 44720 }, result: 'Check desk' },
  { name: 'reject zero on opening', invalid: [0, 0] },
  { name: 'reject too many misses', invalid: [10500, 21] },
  { name: 'reject long second then finish normally', first: [28678, 2], invalidSecond: [600001, 0], second: [31050, 0], score: [2, 31050] }
]

async function exercise(example, root, bindings, host, api, openDesk) {
  let at = start, boot = 0, serial = 0
  const open = () => openDesk({ root, api, boot: 'run-' + ++boot, now: () => at, answer: example.answer ?? {} })
  let desk = open()
  const restart = async () => { await desk.close(); desk = open() }
  const report = (values, extra = {}) => desk.client.second(id, { ...entry, ...extra, run: run(values) }, { eventId: 'report-' + ++serial })
  const display = (status, attempt = 0, millis = 0) => {
    const snapshot = desk.client.get(id)
    assert.ok(snapshot, 'ticket missing')
    assert.deepEqual(api.rallyViews.v1(snapshot.state), { status, attempt, millis })
  }
  const waiting = () => {
    display('Waiting')
    assert.deepEqual(desk.calls(), [])
    assert.equal(desk.client.get(id).wake.dueAtMs, start + 90000)
  }
  try {
    if (example.invalid) {
      assert.throws(() => desk.client.create(id, { ...entry, first: run(example.invalid) }), RefinementError)
      assert.equal(desk.client.get(id), null)
      assert.deepEqual(desk.calls(), [])
      return
    }
    desk.client.create(id, { ...entry, first: run(example.first) })
    waiting()
    if (example.invalidSecond) {
      assert.throws(() => report(example.invalidSecond), RefinementError)
      waiting()
    }
    if (example.foreign) {
      at = start + 15000
      report([10900, 0], example.foreign)
      waiting()
    }
    if (example.reboot === 'waiting') {
      at = start + 20500
      await restart()
      waiting()
    }
    if (example.alarm) {
      at = start + 89999
      await desk.client.runner.pump(id)
      waiting()
      at = start + 90000
    } else {
      at = start + (example.at ?? 37651)
      report(example.second)
      display('Sending')
      assert.deepEqual(desk.calls(), [])
      report([1, 0])
      display('Sending')
      if (example.reboot === 'queued') {
        at += 60000
        await restart()
        display('Sending')
        assert.deepEqual(desk.calls(), [])
      }
    }
    const [attempt, millis] = example.score
    const rows = [{ ...entry, attempt, millis, outcome: example.outcome ?? 'stored' }]
    if (example.reboot === 'crash') {
      await desk.close()
      const child = spawnSync(process.execPath, [
        '--disable-warning=ExperimentalWarning', worker, bindings, host, root, String(at), id
      ], { encoding: 'utf8', timeout: 15000 })
      at += 1000
      desk = open()
      assert.equal(child.status, 79, child.stderr || String(child.error))
      assert.deepEqual(desk.calls(), rows)
      display('Sending')
    }
    const finished = () => {
      assert.deepEqual(desk.calls(), rows)
      if (example.result) display(example.result)
      else display('Posted', attempt, millis)
      assert.equal(desk.client.get(id).wake.kind, 'Blocked')
    }
    await desk.client.runner.pumpUntilQuiescent(id, 4)
    finished()
    if (example.reboot === 'finished') await restart()
    at += 180000
    await desk.client.runner.pump(id)
    finished()
  } finally { await desk.close() }
}

export async function testAll(bindings, host, scratch) {
  const api = await import(bindings)
  const { openDesk } = await import(host)
  const failures = []
  for (const example of examples) {
    const root = mkdtempSync(join(scratch, 'example-'))
    try { await exercise(example, root, bindings, host, api, openDesk) }
    catch (error) { failures.push({ name: example.name, type: error.name, message: error.message }) }
    finally { rmSync(root, { recursive: true }) }
  }
  return { total: examples.length, failures }
}
