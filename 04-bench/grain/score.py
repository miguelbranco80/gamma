"""Check the archived reader packet and score evidence against the independent trace oracle."""
from collections import Counter
from hashlib import sha256
import json, re
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
manifest = here / "freeze.json"
cases = json.loads(manifest.read_text())["applications"]
archive = Path(sys.argv[1]) if len(sys.argv) > 1 else here / "6edf182.json"
study = json.loads(archive.read_text())
assert study["frozen"] == sha256(manifest.read_bytes()).hexdigest()
ids = set(cases) - {"base"}
assert set(study["reports"]) == ids
for key, report in study["reports"].items():
    encoded = ("\n".join(report["text"]) + "\n").encode()
    assert sha256(encoded).hexdigest() == report["sha256"], key
    assert len(encoded) == report["bytes"]
    assert report["exit"] in (0, 1, 2) and report["stderr_bytes"] == 0

for mode in ("exact","ignoring line references"):
    groups = {}
    for key, report in study["reports"].items():
        raw = "\n".join(report["text"])
        signature = raw if mode == "exact" else re.sub(r"\(line \d+\)","(line #)",raw)
        groups.setdefault(signature,[]).append(key)
    mixed = [keys for keys in groups.values() if len({bool(cases[k]["affected"]) for k in keys})>1]
    print(mode,len(groups),"reports, mixed groups",mixed)

assert len(study["readers"])==2
for n, decisions in enumerate(study["readers"], 1):
    assert set(decisions) == ids
    assert set(decisions.values()) <= {"violates", "supports", "unknown"}
    print("Reader", n)
    for kind in ("fault", "policy", "same"):
        keys = [key for key in sorted(ids) if cases[key]["role"] == kind]
        print(" ", kind, dict(Counter(decisions[k] for k in keys)))
    print("  Violations flagged", sorted(k for k in ids if decisions[k] == "violates"))
    print("  Departures missed", sorted(k for k in ids if cases[k]["affected"] and decisions[k] != "violates"))
    print("  Matching cases flagged", sorted(k for k in ids if not cases[k]["affected"] and decisions[k] == "violates"))
