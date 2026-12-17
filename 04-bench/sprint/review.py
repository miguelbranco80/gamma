"""Verify the historical votes or collect new reviews, always without showing Gamma the brief."""
import json
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, digest, modes, score

inputs = "f8c4542be3da0a824be11aa71b6895791a7d60b7fe35994300ffa58a295449a4"


def sources():
    packet = json.loads(subprocess.check_output(["node", here / "replay.mjs", "packet"]))
    data = {k: packet[k].encode() for k in sorted(packet)}
    assert digest("".join(f"{digest(raw)}  {k}\n" for k, raw in data.items()).encode()) == inputs
    assert data.pop("BRIEF.md") == (here / "packet/BRIEF.md").read_bytes()
    base = data.pop("baseline.gamma")
    cases = {k[:-6]: raw for k, raw in data.items()}
    ledger = json.loads((here / "results.json").read_bytes())
    assert ledger["misses"] == [] and len(cases) == 20
    differences = {}
    for row in ledger["results"]:
        assert row["observed"] == row["prediction"] == ("disagrees" if row["failures"] else "agrees")
        if row["target"] == "source":
            differences[row["id"]] = [x["name"] for x in row["failures"]]
    assert set(differences) == set(cases)
    return base, cases, differences


if __name__ == "__main__":
    base, cases, differences = sources()
    if len(sys.argv) == 3 and sys.argv[1] in modes:
        capture(sys.argv[1], Path(sys.argv[2]), here / "packet", inputs, base, cases)
    else:
        score(sys.argv[1:], here / "435acb8.json", inputs, digest((here / "packet/BRIEF.md").read_bytes()),
              cases, differences)
