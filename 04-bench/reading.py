"""Check sealed reviews or collect new ones without reusing reader decisions."""
from collections import Counter, defaultdict
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

modes = ("brief", "pair", "recover")
gamma = Path(__file__).resolve().parents[1] / "compiler/bin/gamma"
exits = {"analyzed": 0, "preserved": 0, "invalid": 1, "changed": 1, "incompatible": 1,
         "review": 1, "failed": 1, "unverified": 2}


def digest(raw):
    return sha256(raw).hexdigest()


def capture(mode, output, here, inputs, base, cases):
    assert mode in (*modes, "full", "decisions")
    brief = digest((here / "BRIEF.md").read_bytes())
    output.mkdir()
    packet = output / "packet"
    packet.mkdir()
    reports = {}
    for key, candidate in cases.items():
        files = {"old.gamma": base, "new.gamma": candidate} if mode == "pair" else {"main.gamma": candidate}
        with TemporaryDirectory(prefix="gamma-reading-") as tmp:
            for name, raw in files.items():
                (Path(tmp) / name).write_bytes(raw)
            command = [gamma, "review", *files]
            if mode != "full":
                command.append("--decisions" if mode == "decisions" else "--brief")
            command.extend(["--out", "audit"])
            if mode == "recover":
                command.append("--recover")
            job = subprocess.run(command, cwd=tmp, capture_output=True, timeout=250)
            assert job.returncode in (0, 1, 2) and not job.stderr, (key, job.returncode, job.stderr)
            report = json.loads((Path(tmp) / "audit/report.json").read_bytes())
            assert report["files"] == list(files)
        assert all(k.encode() not in job.stdout for k in cases)
        (packet / (key + ".txt")).write_bytes(job.stdout)
        reports[key] = {"status": report["status"], "exit": job.returncode,
                        "sha256": digest(job.stdout), "text": job.stdout.decode().splitlines()}
    shutil.copyfile(here / "BRIEF.md", packet / "BRIEF.md")
    result = {"inputs": inputs, "brief": brief, "mode": mode, "reports": reports}
    raw = (json.dumps(result, indent=2, ensure_ascii=False) + "\n").encode()
    (output / "frozen.json").write_bytes(raw)
    print(mode, digest(raw))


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


def load(keys, args, archive, inputs, brief):
    if len(args) == 3:
        results = {}
        for mode, path in zip(modes, args):
            row = json.loads((Path(path) / "frozen.json").read_bytes())
            assert (row["mode"], row["inputs"], row["brief"]) == (mode, inputs, brief)
            results[mode] = row["reports"]
        return results, []
    assert len(args) <= 1, "pass one archive or three directories in brief, pair, recover order"
    path = Path(args[0]) if args else archive
    data = json.loads(path.read_bytes())
    assert (data["inputs"], data["brief"]) == (inputs, brief)
    results = {}
    for mode in modes:
        reports = expand(data["reports"][mode], keys)
        check({"inputs": inputs, "brief": brief, "mode": mode, "reports": reports}, data["sealed"][mode])
        results[mode] = reports
    check(data["votes"], data["sealed"]["votes"])
    return results, data["votes"]


def score(args, archive, inputs, brief, cases, differences):
    outputs, readers = load(cases, args, archive, inputs, brief)
    tally(outputs, readers, cases, differences)


def tally(outputs, readers, cases, differences):
    keys = set(cases)
    assert set(differences) == keys
    changed = {k for k in keys if differences[k]}
    same = keys - changed
    print(len(changed), "departures,", len(same), "matching,",
          sum(map(len, differences.values())), "differing histories")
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


def score_full(archive, inputs, brief, cases, differences):
    # The first long-form trial sealed a per-file hash, exit code, verdict and line count.
    # Keep each line once and check the original bytes of each report during scoring.
    data = json.loads(archive.read_bytes())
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
