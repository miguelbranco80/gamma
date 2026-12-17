"""Check the sealed reading trials or prepare new reports with anonymous filenames."""
import json
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, digest, modes, score, score_full

inputs = "1d14ba4ba26868e743c7dfb781c58ba35032966d130ba84e7295154a070ed1e4"


def sources():
    packet = json.loads(subprocess.check_output(["node", here / "replay.mjs", "packet"]))
    data = {k: packet[k].encode() for k in sorted(packet)}
    assert digest("".join(f"{digest(raw)}  {k}\n" for k, raw in data.items()).encode()) == inputs
    assert data.pop("BRIEF.md") == (here / "packet/BRIEF.md").read_bytes()
    base = data.pop("baseline.gamma")
    cases = {k[:-6]: raw for k, raw in data.items()}
    ledger = json.loads((here / "observations.json").read_bytes())
    assert len(cases) == 20 and set(ledger) - set(cases) == {"baseline", "double-insert", "wrong-ticket"}
    return base, cases, {k: ledger[k] for k in cases}


if __name__ == "__main__":
    base, cases, differences = sources()
    brief = digest((here / "packet/BRIEF.md").read_bytes())
    if sys.argv[1:] in (["full"], ["full", "7fc4793"], ["full", "e6131ec"]):
        revision = sys.argv[2] if len(sys.argv) > 2 else "7fc4793"
        score_full(here / f"full-{revision}.json", inputs, brief, cases, differences)
    elif len(sys.argv) == 3 and sys.argv[1] in (*modes, "full"):
        capture(sys.argv[1], Path(sys.argv[2]), here / "packet", inputs, base, cases)
    else:
        score(sys.argv[1:], here / "7fc4793.json", inputs, brief, cases, differences)
