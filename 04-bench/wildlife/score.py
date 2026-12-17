"""Score a frozen reading or summarize two fresh executions without reusing reader votes."""
from collections import Counter
from pathlib import Path
import json
import sys
from observe import digest, here, manifest, sealed


def inputs():
    if len(sys.argv) == 3:
        left, right = (json.loads((Path(d) / "results.json").read_text()) for d in sys.argv[1:])
        assert left["mode"] == "brief" and right["mode"] == "pair"
        assert left["frozen"] == right["frozen"] == sealed
        return left["reports"], right["reports"], []
    assert len(sys.argv) <= 2, "pass an archive or two result directories"
    archive = Path(sys.argv[1]) if len(sys.argv) == 2 else here / "4f729ec.json"
    reading = json.loads(archive.read_text())
    assert reading["frozen"] == sealed
    reports = {}
    for item in reading["reports"]:
        for key in item["ids"]:
            assert key not in reports
            reports[key] = item
    return reports, reading["pairs"], reading["readers"]


def score():
    assert digest(manifest.read_bytes()) == sealed
    cases = json.loads(manifest.read_text())["results"]
    brief, pairs, readers = inputs()
    keys = set(cases) - {"base"}
    assert set(brief) == set(pairs) == keys
    for item in brief.values():
        raw = ("\n".join(item["text"]) + "\n").encode()
        assert item["sha256"] == digest(raw)
        assert item["text"][0] == item["status"].upper() + "  main.gamma"
    counts = Counter(r["sha256"] for r in brief.values())
    print("Distinct reports", len(counts), "group sizes", sorted(counts.values(), reverse=True))
    host = {k for k in keys if cases[k]["host"] != cases["base"]["host"]}
    changed = {k for k in keys - host if cases[k]["departures"]}
    for group, ids in [("Gamma departures", changed), ("Matching schedules", keys - host - changed), ("Host", host)]:
        print(group, len(ids), "departing schedules", sum(len(cases[k]["departures"]) for k in ids))
        for kind, reports in [("single", brief), ("pair", pairs)]:
            print(" ", kind, dict(sorted(Counter(reports[k]["status"] for k in ids).items())))
    for i, votes in enumerate(readers, 1):
        assert set(votes) == keys and set(votes.values()) <= {"violates", "unknown", "meets"}
        flagged = {k for k in keys if votes[k] == "violates"}
        print("Reader", i, "Gamma departures flagged", len(flagged & changed), "of", len(changed),
              "other flags", sorted(flagged - changed), "unknown", list(votes.values()).count("unknown"))


if __name__ == "__main__":
    score()
