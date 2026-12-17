import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { apply, edits } from "./key.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const packet = join(here, "packet");

const brief = `# Two observers at a roost

Our volunteer group runs paired bird counts. Open one census for a survey code, species and maximum allowed gap. The field app supplies authenticated observer names. Compare names and species exactly. Counts and the gap are whole numbers from zero through 100,000.

Start Open. Ignore counts of other species. The first relevant count moves us to Waiting. While waiting, a correction from that observer replaces their reading. Stop closes an Open or Waiting census as Closed. A different observer completes the pair. If the counts differ by more than the allowed gap, finish as Disputed without contacting the atlas.

Otherwise submit one entry to the atlas with the survey code, species, both names in reporting order and the lower count. Show Sending. Ignore further counts and Stop once the pair is complete. An explicit refusal ends as Declined. After a timeout or interrupted write, show Checking and look up the survey and species. Never resubmit. Allow five seconds per atlas request.

Publish only when the atlas confirms our exact entry with a nonempty accession, either directly or by lookup. Show Published. A mismatched or incomplete confirmation, missing entry or lookup timeout ends as Unconfirmed.

Show the provisional count while Waiting and the submitted count while Sending, Checking or Published. Show no count at other stages. Display the accession only when Published, otherwise an empty string. Finished results stay final.
`;

const baseline = `module Census
version 1

type Birds = Nat where self <= 100000
type Reading { observer: String, birds: Birds }
type Entry {
  survey: String,
  species: String,
  lead: String,
  partner: String,
  birds: Birds
}
type Slip { entry: Entry, accession: String }
type Summary { stage: String, birds: Option<Birds>, accession: String }

fn agrees(a: Birds, b: Birds, gap: Birds) -> Bool {
  a <= b + gap && b <= a + gap
}

fn lower(a: Birds, b: Birds) -> Birds {
  if a <= b { a } else { b }
}

fn confirms(expected: Entry, slip: Slip) -> Bool {
  slip.entry == expected && slip.accession != ""
}

event {
  Count { species: String, observer: String, birds: Birds }
  Stop
}

external Atlas {
  send submit(entry: Entry, timeout: Duration)
    -> Accepted(Slip) | Refused | TimedOut | UncertainCrash
  send readonly find(survey: String, species: String, timeout: Duration)
    -> Found(Slip) | Missing | TimedOut
}

states v1 {
  Open
  Waiting(Reading)
  Sending(Entry)
  Checking(Entry)
  terminal Closed
  terminal Disputed
  terminal Declined
  terminal Unconfirmed
  terminal Published(Slip)
}

machine Census(survey: String, species: String, gap: Birds) uses Atlas {
  init() => { enter Open }

  state Open {
    on Stop => { enter Closed }
    on Count(c) => {
      if c.species == species {
        enter Waiting(Reading { observer: c.observer, birds: c.birds })
      } else {
        stay Open
      }
    }
  }

  state Waiting(first) {
    on Stop => { enter Closed }
    on Count(c) => {
      if c.species != species {
        stay Waiting(first)
      } else {
        if c.observer == first.observer {
          stay Waiting(first with { birds: c.birds })
        } else {
          if agrees(first.birds, c.birds, gap) {
            let entry = Entry {
              survey: survey,
              species: species,
              lead: first.observer,
              partner: c.observer,
              birds: lower(first.birds, c.birds)
            }
            send Atlas.submit(entry, timeout: 5s)
            enter Sending(entry)
          } else {
            enter Disputed
          }
        }
      }
    }
  }

  state Sending(entry) {
    ignore Count
    ignore Stop
    on Atlas.submit::Refused => { enter Declined }
    on Atlas.submit::Accepted(slip) => {
      if confirms(entry, slip) { enter Published(slip) }
      else { enter Unconfirmed }
    }
    on Atlas.submit::{TimedOut | UncertainCrash} => {
      send Atlas.find(survey, species, timeout: 5s)
      enter Checking(entry)
    }
  }

  state Checking(entry) {
    ignore Count
    ignore Stop
    on Atlas.find::Found(slip) => {
      if confirms(entry, slip) { enter Published(slip) }
      else { enter Unconfirmed }
    }
    on Atlas.find::{Missing | TimedOut} => { enter Unconfirmed }
  }
}

view v1 -> Summary {
  Open => Summary { stage: "Open", birds: None, accession: "" }
  Waiting(r) => Summary { stage: "Waiting", birds: Some(r.birds), accession: "" }
  Sending(e) => Summary { stage: "Sending", birds: Some(e.birds), accession: "" }
  Checking(e) => Summary { stage: "Checking", birds: Some(e.birds), accession: "" }
  Closed => Summary { stage: "Closed", birds: None, accession: "" }
  Disputed => Summary { stage: "Disputed", birds: None, accession: "" }
  Declined => Summary { stage: "Declined", birds: None, accession: "" }
  Unconfirmed => Summary { stage: "Unconfirmed", birds: None, accession: "" }
  Published(s) => Summary { stage: "Published", birds: Some(s.entry.birds), accession: s.accession }
}
`;

const files = new Map([["BRIEF.md", brief], ["baseline.gamma", baseline]]);
assert.equal(edits.length, 20);
for (const edit of edits.toSorted((a, b) => a.id.localeCompare(b.id, "en"))) {
  assert.match(edit.id, /^[a-f0-9]{12}$/);
  files.set(edit.id + ".gamma", apply(baseline, edit));
}
assert.equal(files.size, 22);
assert.equal(new Set(files.values()).size, files.size);

const check = process.argv[2] === "--check";
assert.ok(check || process.argv.length === 2, "Usage: node generate.mjs [--check]");
if (!check) mkdirSync(packet, { recursive: true });
for (const [name, contents] of files) {
  const target = join(packet, name);
  if (check) assert.equal(readFileSync(target, "utf8"), contents, name);
  else writeFileSync(target, contents);
}
assert.deepEqual(readdirSync(packet).sort(), [...files.keys()].sort());
console.log(check ? "Packet matches generator." : "Packet generated.");
