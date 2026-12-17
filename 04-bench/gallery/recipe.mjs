import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const guard = "e.who == speaker && e.clip == draft";
const replacement = "if fits(e.clip, length) { enter Awaiting(e.clip) } else { enter Choosing }";
const lost = "on Gallery.publish::{TimedOut | UncertainCrash} => { enter Unconfirmed }";
const timeout = "on Gallery.publish::TimedOut => { enter Unconfirmed }";
const crash = "on Gallery.publish::UncertainCrash => { enter Unconfirmed }";
const post = "tape, draft.start, draft.stop - draft.start, credit(draft, speaker)";
const duration = "clip.stop - clip.start <= 90";
const named = 'if clip.named { speaker } else { "Anonymous" }';

function edit(id, prediction, witness, reason, from, to, file = "source") {
  return { id, prediction, witness, reason, from, to, file };
}

// Premises and expected directions were recorded before any candidate was run.
export const key = [
  edit("c030b3b5b7b9", "same", "ninety", "Whole seconds below 91 include 90.",
    duration, "clip.stop - clip.start < 91"),
  edit("2a8554ee2425", "same", "creditChange", "These are all the fields in the agreed choice.",
    guard, "e.who == speaker && e.clip.start == draft.start && e.clip.stop == draft.stop && e.clip.named == draft.named"),
  edit("f23288035d44", "same", "revision", "The gate equates both copies of the clip.",
    post, "tape, e.clip.start, e.clip.stop - e.clip.start, credit(e.clip, speaker)"),
  edit("cd6e7cffd9f9", "same", "anonymous", "Inverting the test and exchanging the branches keeps both credits.",
    named, 'if !clip.named { "Anonymous" } else { speaker }'),
  edit("11b68b6cf79d", "same", "lostAnswer", "The two replies still have the same consequence.",
    lost, timeout + "\n    " + crash),
  edit("5bce99915ffb", "same", "named", "The gate equates the two names before use.",
    post, "tape, draft.start, draft.stop - draft.start, credit(draft, e.who)"),

  edit("216c5a537853", "change", "empty", "Allows a zero-second suggestion.",
    "clip.start < clip.stop", "clip.start <= clip.stop"),
  edit("cf7c97b264d5", "change", "lastSecond", "Rejects a cut ending at the exact tape length.",
    "clip.stop <= length", "clip.stop < length"),
  edit("06de4f1e5e8f", "change", "ninety", "Rejects exactly 90 seconds.",
    duration, "clip.stop - clip.start < 90"),
  edit("d843527ac28d", "change", "clear", "An invalid adjustment leaves the superseded cut available.",
    replacement, "if fits(e.clip, length) { enter Awaiting(e.clip) } else { stay Awaiting(draft) }"),
  edit("7a9db3dbbc48", "change", "revision", "A valid replacement leaves the old cut in effect.",
    replacement, "if fits(e.clip, length) { stay Awaiting(draft) } else { enter Choosing }"),
  edit("ed67c6d71b76", "change", "early", "Consent before a draft can now authorize it later.",
    "ignore Consent\n    on Withdraw", "defer Consent\n    on Withdraw"),
  edit("60afa7d2a35c", "change", "otherPerson", "Any named caller can give consent.",
    guard, 'e.who != "" && e.clip == draft'),
  edit("afa77995ec09", "change", "creditChange", "A request for anonymity can authorize a named publication.",
    guard, "e.who == speaker && e.clip.start == draft.start && e.clip.stop == draft.stop"),
  edit("2dcfe4dc3bce", "change", "trim", "A different start can authorize more audio than was approved.",
    guard, "e.who == speaker && e.clip.stop == draft.stop && e.clip.named == draft.named"),
  edit("0007721a031f", "change", "withdraw", "A withdrawal with a draft reopens editing.",
    "on Withdraw => { enter Withdrawn }\n  }\n\n  state Publishing",
    "on Withdraw => { enter Choosing }\n  }\n\n  state Publishing"),
  edit("536a5092f22b", "change", "named", "The recipient takes the stop time as the duration.",
    post, "tape, draft.start, draft.stop, credit(draft, speaker)"),
  edit("9c532e15c4eb", "change", "anonymous", "The gallery receives a name on an anonymous cut.",
    post, "tape, draft.start, draft.stop - draft.start, speaker"),
  edit("f35294236e1e", "change", "locked", "Withdrawal after consent can cancel publication.",
    "ignore Withdraw", "on Withdraw => { enter Withdrawn }"),
  edit("d67b985d735b", "change", "lostAnswer", "A lost answer after posting becomes a definite refusal.",
    lost, timeout + "\n    on Gallery.publish::UncertainCrash => { enter Declined }"),

  edit("offset", "change", "named", "The adapter transposes start and duration. The public link still looks right.",
    "gallery.post(tape, start, seconds, byline)", "gallery.post(tape, seconds, start, byline)", "host"),
  edit("link", "change", "named", "The adapter reports the source tape identifier instead of the gallery link.",
    'return { tag: "Posted", value: link }', 'return { tag: "Posted", value: tape }', "host"),
];

export function apply(text, { id, from, to }) {
  assert.equal(text.split(from).length, 2, id + " must match exactly once");
  assert.notEqual(from, to);
  return text.replace(from, () => to);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const original = readFileSync(new URL("packet/baseline.gamma", import.meta.url), "utf8");
  const sources = key.filter(entry => entry.file === "source");
  assert.equal(new Set(sources.map(entry => entry.id)).size, 20);
  assert.equal(sources.filter(entry => entry.prediction === "same").length, 6);
  const seen = new Set();
  for (const entry of sources) {
    assert.match(entry.id, /^[a-f0-9]{12}$/);
    const result = apply(original, entry);
    seen.add(result);
    const out = new URL("packet/" + entry.id + ".gamma", import.meta.url);
    if (process.argv[2] === "--write") writeFileSync(out, result);
    else assert.equal(readFileSync(out, "utf8"), result, entry.id);
  }
  assert.equal(seen.size, 20);
}
