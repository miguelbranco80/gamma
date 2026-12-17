"""Compare the anonymous reports with the playout histories."""
import json
import sys
from observe import brief, here, inputs, sources
from reading import score

if __name__ == "__main__":
    _, cases = sources()
    keys = set(cases)
    traces = json.loads((here / "traces.json").read_bytes())
    assert set(traces) == keys
    changed = {k for k in keys if traces[k]["differingHistories"]}
    assert changed == {e["id"] for e in json.loads((here / "edits.json").read_bytes()) if e["expected"] == "changed"}
    score(sys.argv[1:], here / "830de3c.json", inputs, brief, cases,
          {k: row["differingHistories"] for k, row in traces.items()})
