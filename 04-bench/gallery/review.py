"""Check the two sealed reading trials or prepare new reports with anonymous filenames."""
import json
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, check, digest, modes, score, tally

inputs = "eaf6746f234e4096e77927881e520130daefede0ab2a4535ca9be031f191dd3d"


def sources():
    packet = json.loads(subprocess.check_output(["node", here / "replay.mjs", "packet"]))
    data = {k: packet[k].encode() for k in sorted(packet)}
    assert digest("".join(f"{digest(raw)}  {k}\n" for k, raw in data.items()).encode()) == inputs
    assert data.pop("BRIEF.md") == (here / "packet/BRIEF.md").read_bytes()
    base = data.pop("baseline.gamma")
    cases = {k[:-6]: raw for k, raw in data.items()}
    ledger = json.loads((here / "observations.json").read_bytes())
    assert len(cases) == 20 and set(ledger) - set(cases) == {"baseline", "offset", "link"}
    return base, cases, {k: ledger[k] for k in cases}


def full(brief, cases, differences):
    # The first long-form trial sealed a per-file hash, exit code, verdict and line count.
    # Keep each line once and check the original bytes of each report during scoring.
    data = json.loads((here / "full-6e4ec80.json").read_bytes())
    assert (data["inputs"], data["brief"]) == (inputs, brief)
    for key in ("metadata", "votes"):
        check(data[key], data["sealed"][key])
    assert set(data["rows"]) == set(data["metadata"]) == set(cases)
    reports = {}
    for key, row in data["metadata"].items():
        indices = data["rows"][key]
        assert len(indices) == row["lines"]
        assert all(type(i) is int and 0 <= i < len(data["lines"]) for i in indices)
        reports[key] = {**row, "text": [data["lines"][i] for i in indices]}
    tally({"full": reports}, data["votes"], cases, differences)


if __name__ == "__main__":
    base, cases, differences = sources()
    brief = digest((here / "packet/BRIEF.md").read_bytes())
    if len(sys.argv) == 3 and sys.argv[1] in (*modes, "full"):
        capture(sys.argv[1], Path(sys.argv[2]), here / "packet", inputs, base, cases)
    elif sys.argv[1:] == ["full"]:
        full(brief, cases, differences)
    else:
        score(sys.argv[1:], here / "6e4ec80.json", inputs, brief, cases, differences)
