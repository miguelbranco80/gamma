// Opaque labels were drawn independently of the edits. The packet is written in label order.
const fault = (id, reason, before, after, witness) => ({
  id, reason, before, after, witness, prediction: 'disagrees', target: 'source'
})
const refactor = (id, reason, before, after) => ({
  id, reason, before, after, prediction: 'agrees', target: 'source'
})
const control = (...args) => ({ ...fault(...args), target: 'host' })

export const edits = [
  fault('8080a8839421', 'Use the old two second gate penalty.',
    'run.misses * 2500', 'run.misses * 2000', 'lower total despite slower clock'),
  fault('9e4553229e8c', 'Compare the second raw reading with the corrected first total.',
    'let b = adjusted(second)', 'let b = second.elapsed', 'faster clock loses on penalties'),
  fault('e53212da4417', 'Keep the first attempt on every total tie.',
    'b < a || (b == a && second.misses < first.misses)', 'b < a', 'tied total with fewer misses'),
  fault('56939f042a69', 'Use the latest report on a completely tied pair.',
    'second.misses < first.misses', 'second.misses <= first.misses', 'exact tie keeps first run'),
  fault('2a9d2bba19e5', 'Admit a report in the first ineligible millisecond.',
    'now < cutoff', 'now <= cutoff', 'report races alarm at cutoff'),
  fault('eb632b072854', 'Filter a report only when both identifiers are wrong.',
    'report.heat != heat || report.bib != bib', 'report.heat != heat && report.bib != bib',
    'other bib cannot postpone alarm'),
  fault('404c187c461c', 'Reenter the waiting state after stray input and postpone its alarm.',
    'stay Waiting(cutoff)', 'enter Waiting(cutoff)', 'other bib cannot postpone alarm'),
  fault('6096ab7fda49', 'Send the initial score even when the saved winner has changed.',
    'send Board.post(best, timeout: 5s)', 'send Board.post(initial, timeout: 5s)',
    'one millisecond decides'),
  fault('04f77f95c53b', 'Skip the correction on the alarm route.',
    'let only = Score { heat: heat, bib: bib, attempt: 1, millis: adjusted(first) }',
    'let only = Score { heat: heat, bib: bib, attempt: 1, millis: first.elapsed }',
    'alarm alone at upper limits'),
  fault('b99f577a410a', 'Trust the bib and numbers even if they came from another heat.',
    'receipt == expected',
    'receipt.bib == expected.bib && receipt.attempt == expected.attempt && receipt.millis == expected.millis',
    'receipt for other heat'),
  fault('2127c7057b54', 'Mark a lost write acknowledgment as an explicit refusal.',
    'on Board.post::{TimedOut | UncertainCrash} => { enter CheckDesk }',
    'on Board.post::TimedOut => { enter CheckDesk }\n    on Board.post::UncertainCrash => { enter Rejected }',
    'reply lost at board commit'),
  fault('59f2cb4ad94e', 'Display a fixed attempt on success.',
    'attempt: s.attempt', 'attempt: 1', 'one millisecond decides'),
  fault('7b458296b03b', 'Exclude the slowest legal time.',
    'self <= 600000', 'self < 600000', 'bounds inclusive on both attempts'),
  fault('9f9eb5eee7f2', 'Show a pending score as an open contest.',
    'status: "Sending"', 'status: "Waiting"', 'queued score survives restart'),

  refactor('269469bbbf16', 'Compute the gate cost first. The declared bounds keep both orders exact.',
    'run.elapsed + run.misses * 2500', '2500 * run.misses + run.elapsed'),
  refactor('94a470ec7164', 'Write the rejection guard as the negation of a valid pair.',
    'report.heat != heat || report.bib != bib', '!(report.heat == heat && report.bib == bib)'),
  refactor('f237f22715f9', 'Express the ordering as better or equal, subject to the tie break.',
    'b < a || (b == a && second.misses < first.misses)',
    'b <= a && (b != a || second.misses < first.misses)'),
  refactor('6f2c298338df', 'Spell out the two distinct ways to lose the acknowledgment.',
    'on Board.post::{TimedOut | UncertainCrash} => { enter CheckDesk }',
    'on Board.post::TimedOut => { enter CheckDesk }\n    on Board.post::UncertainCrash => { enter CheckDesk }'),
  refactor('c3f504bd161a', 'Compare every field of the receipt explicitly.',
    'receipt == expected',
    'receipt.heat == expected.heat && receipt.bib == expected.bib\n        && receipt.attempt == expected.attempt && receipt.millis == expected.millis'),
  refactor('ff78910f1421', 'Start the selection with the first run and swap the two branches.',
    'if useSecond {\n          initial with { attempt: 2, millis: adjusted(report.run) }\n        } else { initial }',
    'if !useSecond { initial } else {\n          initial with { attempt: 2, millis: adjusted(report.run) }\n        }'),

  control('c58783b7978f', 'A scoreboard adapter drops fractional seconds when encoding the wire body.',
    'const wire = structuredClone(score)',
    'const wire = { ...score, millis: Math.floor(score.millis / 1000) * 1000 }',
    'one millisecond decides'),
  control('46f2f7a4efad', 'A worker mistakenly opens a per-boot desk database.',
    "const dbPath = join(root, 'desk.sqlite')",
    "const dbPath = join(root, 'desk-' + boot + '.sqlite')", 'already posted at restart')
]
