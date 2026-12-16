import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = process.argv[2]
assert(dir, 'Usage: node prepare.mjs NEW_DIR')
const source = readFileSync(new URL('./app.gamma', import.meta.url), 'utf8')
const cases = []
const programs = new Set()

function add(id, kind, note, ...edits) {
  let code = source
  for (const [from, to, count = 1] of edits) {
    assert.equal(code.split(from).length - 1, count, `${id} edit no longer matches`)
    code = code.replaceAll(from, () => to)
  }
  assert(!programs.has(code) && !cases.some(c => c.id === id), id)
  programs.add(code)
  cases.push({ id, kind, note })
  writeFileSync(join(dir, id + '.gamma'), code, { flag: 'wx' })
}

mkdirSync(dir)
add('base', 'baseline', 'Publish aligned caption pairs before the original deadline.')
add('s01', 'fault', 'The French catalog request reuses the English file.',
  ['locate.french(cut, french,', 'locate.french(cut, english,'])
add('s02', 'equivalent', 'Extract the signed adjustment into a shared helper.',
  ['fn aligned', `fn correction(en: Position, fr: Position) -> Int {
  en - fr
}

fn aligned`],
  ['en.at - frAt', 'correction(en.at, frAt)'],
  ['enAt - fr.at', 'correction(enAt, fr.at)'])
add('s03', 'fault', 'A cached cue for a different cut passes if the file matches.',
  ['cue.cut == cut && cue.file == file', 'cue.file == file'])
add('s04', 'intentional', 'Shorten the publishing window to ten seconds.',
  ['12s', '10s', 2])
add('s05', 'fault', 'Re-enter checking when English finishes first, retiring the other read.',
  ['stay Checking(w with { other: Some(en.at)', 'enter Checking(w with { other: Some(en.at)'])
add('s06', 'equivalent', 'Spell out the saved check instead of updating the record.',
  ['w with { other:', 'Check { deadline: w.deadline, other:', 2])
add('s07', 'fault', 'Reverse the adjustment when French finishes last.',
  ['enAt - fr.at', 'fr.at - enAt'])
add('s08', 'fault', 'Compare positions in ten-millisecond bins, truncating the excess.',
  ['shift >= -120 && shift <= 120', 'shift / 10 >= -12 && shift / 10 <= 12'])
add('s09', 'equivalent', 'Compare squared distances. Even a full day squared fits exactly.',
  ['shift >= -120 && shift <= 120', 'shift * shift <= 14400'])
add('s10', 'fault', 'Give the feed a fresh window when the second check finishes.',
  ['safe_until: w.deadline', 'safe_until: now + 12s', 2])
add('s11', 'intentional', 'Limit advances of the French track to 80 ms. Keep the delay allowance.',
  ['shift >= -120', 'shift >= -80'])
add('s12', 'fault', 'Allow the final English cue exactly at cutoff to queue an update.',
  ['now >= w.deadline || !matches(en', 'now > w.deadline || !matches(en'])
add('s13', 'equivalent', 'Invert the identity test and give each failed write its own arm.',
  ['cue.cut == cut && cue.file == file', '!(cue.file != file || cue.cut != cut)'],
  ['on Feed.attach::{TimedOut | UncertainCrash} => { enter Audit }',
   'on Feed.attach::TimedOut => { enter Audit }\n    on Feed.attach::UncertainCrash => { enter Audit }'])
add('s14', 'fault', 'Treat an interrupted update like a definite refusal.',
  ['{Refused | Expired}', '{Refused | Expired | UncertainCrash}'],
  ['{TimedOut | UncertainCrash}', 'TimedOut'])
add('s15', 'fault', 'Extend withdrawal into a possibly dispatched feed update.',
  ['ignore Withdraw', 'on Withdraw => { enter Withdrawn }'])

writeFileSync(join(dir, 'cases.json'), JSON.stringify(cases, null, 2) + '\n')
