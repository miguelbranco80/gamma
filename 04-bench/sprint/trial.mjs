import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { edits } from './edits.mjs'
import { testAll } from './examples.mjs'

process.chdir(fileURLToPath(new URL('.', import.meta.url)))
const gamma = resolve('../../compiler/bin/gamma')
const read = name => readFileSync(name, 'utf8')
const writeOnce = (name, data) => writeFileSync(name, data, { flag: 'wx' })
const base = 'packet/baseline.gamma'
const host = 'host.mjs'
const frozen = 'SHA256SUMS'
const ordered = [...edits].sort((a, b) => a.id.localeCompare(b.id))
const variant = edit => edit.target === 'source' ? 'packet/' + edit.id + '.gamma' : 'controls/' + edit.id + '.mjs'

function materialize(edit) {
  const text = read(edit.target === 'source' ? base : host)
  assert.equal(text.split(edit.before).length, 2, 'ambiguous edit ' + edit.id)
  const changed = text.replace(edit.before, () => edit.after)
  assert.notEqual(changed, text)
  return changed
}

function manifest() {
  const inputs = [
    'README.md', 'packet/BRIEF.md', base, 'plan.md', 'edits.mjs', 'examples.mjs', 'host.mjs',
    'interrupt.mjs', 'trial.mjs', ...ordered.map(variant)
  ].sort()
  for (const dir of ['packet', 'controls']) {
    assert.deepEqual(readdirSync(dir).sort(), inputs.filter(s => s.startsWith(dir + '/')).map(s => s.slice(dir.length + 1)))
  }
  return inputs.map(name => createHash('sha256').update(readFileSync(name)).digest('hex') + '  ' + name + '\n').join('')
}

function check() {
  assert.equal(manifest(), read(frozen), 'frozen files changed')
  for (const edit of ordered) assert.equal(read(variant(edit)), materialize(edit))
}

function freeze() {
  assert.equal(ordered.filter(e => e.target === 'source').length, 20)
  assert.equal(ordered.filter(e => e.target === 'host').length, 2)
  assert.equal(new Set(ordered.map(e => e.id)).size, ordered.length)
  assert.equal(new Set(ordered.map(materialize)).size, ordered.length)
  mkdirSync('controls')
  for (const edit of ordered) {
    assert.match(edit.id, /^[a-f0-9]{12}$/)
    writeOnce(variant(edit), materialize(edit))
  }
  writeOnce(frozen, manifest())
  check()
}

async function exercise(edit) {
  const src = edit?.target === 'source' ? variant(edit) : base
  const adapter = edit?.target === 'host' ? variant(edit) : host
  const scratch = mkdtempSync(resolve('dist', 'run-'))
  try {
    const bindings = join(scratch, 'bindings.ts')
    const built = spawnSync(gamma, ['build', src, bindings], { encoding: 'utf8' })
    if (built.error) throw built.error
    if (built.status !== 0) return { observed: 'build failed', message: built.stderr + built.stdout }
    const report = await testAll(bindings, resolve(adapter), scratch)
    return { observed: report.failures.length ? 'disagrees' : 'agrees', ...report }
  } finally { rmSync(scratch, { recursive: true }) }
}

async function baseline() {
  const result = await exercise()
  assert.equal(result.observed, 'agrees', JSON.stringify(result, null, 2))
  console.log('Baseline passed ' + result.total + ' examples')
  return result
}

async function run() {
  check()
  const original = await baseline()
  const results = []
  for (const edit of ordered) {
    const report = await exercise(edit)
    const predictionMissed = report.observed !== edit.prediction
    const witnessMissed = !!edit.witness && !report.failures?.some(f => f.name === edit.witness)
    const result = { id: edit.id, target: edit.target, prediction: edit.prediction, predictionMissed, witnessMissed, ...report }
    results.push(result)
    console.log(result.id, result.observed, result.failures?.length, predictionMissed || witnessMissed ? 'unexpected' : '')
  }
  check()
  const misses = results.filter(r => r.predictionMissed || r.witnessMissed)
  const manifestSha256 = createHash('sha256').update(read(frozen)).digest('hex')
  const report = { manifestSha256, baseline: original, results, misses: misses.map(r => r.id) }
  writeFileSync('dist/results.json', JSON.stringify(report, null, 2) + '\n')
  console.log('Prediction or witness discrepancies:', misses.length)
  if (misses.length) process.exitCode = 1
}

mkdirSync('dist', { recursive: true })
switch (process.argv[2]) {
  case 'baseline': await baseline(); break
  case 'freeze': await baseline(); freeze(); break
  case 'check': check(); break
  case 'run': await run(); break
  default: throw new Error('Use baseline, freeze, check or run')
}
