"""Rebuild the anonymous sources, then capture or score without sending Gamma the brief."""
import json
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, digest, modes, score

inputs = "453ce0976c6a3c20a43111cbb0f85bc9ec26afba8cf86535ab311b492a2b3bb2"
registered = "bd3f4c27d8fc75941c8e41c675795b4c46c013fb434d833734b2590d32aa1d8e"


def manifest(files):
    return digest("".join(f"{digest(files[k])}  {k}\n" for k in sorted(files)).encode())


def sources():
    names = ("README.md", "BRIEF.md", "tint.gamma", "edits.json", "design.sha256", "plan.sha256",
             "cases.mjs", "run.mjs", "bench.mjs", "readings.jsonl")
    files = {k: (here / k).read_bytes() for k in names}
    assert manifest(files) == registered
    base = files["tint.gamma"]
    cases = {}
    edits = json.loads(files["edits.json"])
    for edit in edits:
        old = edit["from"].encode()
        key = edit["id"]
        assert base.count(old) == 1 and key not in cases
        cases[key] = base.replace(old, edit["to"].encode())
    packet = {"baseline.gamma": base, "BRIEF.md": files["BRIEF.md"]}
    packet.update({k + ".gamma": raw for k, raw in cases.items()})
    assert manifest(packet) == inputs
    rows = {r["id"]: r for r in map(json.loads, files["readings.jsonl"].splitlines())}
    assert set(rows) == set(cases) | {"baseline", "host-swapped", "host-zero"}
    for edit in edits:
        row = rows[edit["id"]]
        assert row["source"] == digest(cases[row["id"]])
        assert row["result"] == edit["expected"] == ("different" if row["stops"] else "same")
        if row["stops"]:
            assert edit["witness"] in row["stops"]
    return base, cases, {k: rows[k]["stops"] for k in cases}


if __name__ == "__main__":
    base, cases, differences = sources()
    if len(sys.argv) == 3 and sys.argv[1] in modes:
        capture(sys.argv[1], Path(sys.argv[2]), here, inputs, base, cases)
    else:
        score(sys.argv[1:], here / "2aff719.json", inputs, digest((here / "BRIEF.md").read_bytes()),
              cases, differences)
