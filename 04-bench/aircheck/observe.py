"""Capture anonymous radio station reviews."""
import json
from pathlib import Path
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, digest

inputs = "a3643e763d647c222af9903c440846e8852273a51421aa026311fd530965602c"
brief = "f1cf68b294a61e65672f677071a49a34d5a49ccce3d9cdb3a80e748b3fe9636f"


def sources():
    assert digest((here / "index.json").read_bytes()) == inputs
    assert digest((here / "BRIEF.md").read_bytes()) == brief
    index = json.loads((here / "index.json").read_bytes())
    base = (here / "desk.gamma").read_bytes()
    assert digest(base) == index["baseline"]["sha256"]
    edits = (here / "edits.json").read_bytes()
    assert digest(edits) == "0264a2c0b89d2d56db354241c2f9677586bda41cb22d043b465113b307be0b49"
    cases = {}
    for item in json.loads(edits):
        key = item["id"]
        i = item["line"] - 1
        lines = base.decode().split("\n")
        assert key not in cases and lines[i] == item["before"]
        lines[i] = item["after"]
        changed = "\n".join(lines).encode()
        assert digest(changed) == item["sha256"]
        cases[key] = changed
    assert [{"id": k, "file": k + ".gamma", "sha256": digest(data)}
            for k, data in cases.items()] == index["candidates"]
    return base, cases


if __name__ == "__main__":
    capture(sys.argv[1], Path(sys.argv[2]), here, inputs, *sources())
