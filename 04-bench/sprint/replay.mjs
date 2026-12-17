// Rebuild the sealed packet from one source and the edit list in a temporary
// sibling of this directory. The author's runner resolves the CLI two levels up.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { edits } from './edits.mjs'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
const hash = text => createHash('sha256').update(text).digest('hex')
const seal = read('SHA256SUMS')
assert.equal(hash(seal), '7a9d9475e354796e5ddfcf9b3c10ab40192027d12af976bb07c85fe28a52447f')
const files = { 'README.md': read('author.txt') }
for (const path of ['packet/BRIEF.md', 'packet/baseline.gamma', 'plan.md', 'edits.mjs', 'examples.mjs',
  'host.mjs', 'interrupt.mjs', 'trial.mjs']) files[path] = read(path)
for (const { target, before, after, id } of edits) {
  const source = target === 'source'
  const base = files[source ? 'packet/baseline.gamma' : 'host.mjs']
  assert.equal(base.split(before).length, 2)
  files[source ? 'packet/' + id + '.gamma' : 'controls/' + id + '.mjs'] = base.replace(before, () => after)
}
assert.equal(Object.keys(files).sort().map(k => hash(files[k]) + '  ' + k + '\n').join(''), seal)
const expected = read('results.json')
assert.equal(hash(expected), 'b97d625290311d124d10dc6d0445736aafae158ffa77081e44cf03d32aa9bf73')

if (process.argv[2] === 'packet') {
  // These are the only inputs to the review experiment.
  const names = Object.keys(files).filter(k => k.startsWith('packet/')).sort()
  console.log(JSON.stringify(Object.fromEntries(names.map(k => [k.slice(7), files[k]]))))
} else {
  assert.equal(process.argv.length, 2, 'use replay.mjs or replay.mjs packet')
  const cwd = mkdtempSync(fileURLToPath(new URL('../.sprint-', import.meta.url)))
  try {
    for (const name of ['packet', 'controls']) mkdirSync(join(cwd, name))
    for (const [name, value] of Object.entries({ ...files, SHA256SUMS: seal }))
      writeFileSync(join(cwd, name), value)
    execFileSync(process.execPath, ['trial.mjs', 'run'], { cwd, stdio: 'inherit' })
    const { manifestSha256, baseline, misses, results } = JSON.parse(readFileSync(join(cwd, 'dist/results.json')))
    // Assertion messages can include this checkout's path and Node version.
    const portable = results.map(({ failures, ...row }) => ({
      ...row, failures: failures.map(({ name, type }) => ({ name, type }))
    }))
    assert.deepEqual({ manifestSha256, baseline, misses, results: portable }, JSON.parse(expected))
    console.log('Matched the sealed ledger for 23 × 27 examples, including both host controls.')
  } finally { rmSync(cwd, { recursive: true, force: true }) }
}
