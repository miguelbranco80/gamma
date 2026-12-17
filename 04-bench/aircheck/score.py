"""Check a sealed reading, or measure new outputs without transferring old votes."""
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys
from observe import brief, digest, here, inputs, modes, sources

exits = {"analyzed": 0, "preserved": 0, "invalid": 1, "changed": 1, "incompatible": 1,
         "review": 1, "failed": 1, "unverified": 2}


def expand(data, keys):
    reports = {}
    for row in data:
        for key in row["ids"]:
            assert key not in reports
            reports[key] = {k: v for k, v in row.items() if k != "ids"}
    assert set(reports) == set(keys)
    return {k: reports[k] for k in keys}


def check(raw, expected):
    assert digest((json.dumps(raw, indent=2, ensure_ascii=False) + "\n").encode()) == expected


def load(keys, args):
    if len(args) == 3:
        results = {}
        for mode, path in zip(modes, args):
            row = json.loads((Path(path) / "frozen.json").read_bytes())
            assert (row["mode"], row["inputs"], row["brief"]) == (mode, inputs, brief)
            results[mode] = row["reports"]
        return results, []
    assert len(args) <= 1, "pass one archive or three directories in brief, pair, recover order"
    path = Path(args[0]) if args else here / "830de3c.json"
    data = json.loads(path.read_bytes())
    assert (data["inputs"], data["brief"]) == (inputs, brief)
    results = {}
    for mode in modes:
        reports = expand(data["reports"][mode], keys)
        check({"inputs": inputs, "brief": brief, "mode": mode, "reports": reports}, data["sealed"][mode])
        results[mode] = reports
    check(data["votes"], data["sealed"]["votes"])
    return results, data["votes"]


def score(args):
    _, cases = sources()
    outputs, readers = load(cases, args)
    keys = set(cases)
    traces = json.loads((here / "traces.json").read_bytes())
    assert set(traces) == keys
    changed = {k for k in keys if traces[k]["differingHistories"]}
    assert changed == {e["id"] for e in json.loads((here / "edits.json").read_bytes()) if e["expected"] == "changed"}
    same = keys - changed
    print(len(changed), "departures,", len(same), "matching,",
          sum(len(row["differingHistories"]) for row in traces.values()), "differing histories")
    for mode, reports in outputs.items():
        assert set(reports) == keys
        groups = defaultdict(set)
        for k, row in reports.items():
            assert exits[row["status"]] == row["exit"]
            assert row["text"][0].split()[0] == row["status"].upper()
            raw = ("\n".join(row["text"]) + "\n").encode()
            assert digest(raw) == row["sha256"]
            groups[raw].add(k)
        overlap = [g for g in groups.values() if g & changed and g & same]
        print(mode, len(groups), "distinct reports. Mixed groups (departures, matching)",
              [(len(g & changed), len(g & same)) for g in overlap])
        for label, ids in [("departures", changed), ("matching", same)]:
            print(" ", label, dict(sorted(Counter(reports[k]["status"] for k in ids).items())))
    for i, votes in enumerate(readers, 1):
        assert set(votes) == keys and set(votes.values()) <= {"violates", "unknown", "meets"}
        flagged = {k for k in keys if votes[k] == "violates"}
        print("Reader", i, "departures flagged", len(flagged & changed), "of", len(changed),
              "other flags", sorted(flagged & same), "unknown", list(votes.values()).count("unknown"))


if __name__ == "__main__":
    score(sys.argv[1:])
