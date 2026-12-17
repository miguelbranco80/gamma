"""Capture filename-independent Gamma reviews. Keep only packet/ for fresh readers."""
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

here = Path(__file__).resolve().parent
gamma = here.parents[1] / "compiler/bin/gamma"
modes = ("brief", "pair", "recover")
inputs = "a3643e763d647c222af9903c440846e8852273a51421aa026311fd530965602c"
brief = "f1cf68b294a61e65672f677071a49a34d5a49ccce3d9cdb3a80e748b3fe9636f"


def digest(raw):
    return sha256(raw).hexdigest()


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


def capture(mode, output):
    assert mode in modes
    base, cases = sources()
    output.mkdir()
    packet = output / "packet"
    packet.mkdir()
    reports = {}
    for key, candidate in cases.items():
        files = {"old.gamma": base, "new.gamma": candidate} if mode == "pair" else {"main.gamma": candidate}
        with TemporaryDirectory(prefix="radio-") as tmp:
            for name, raw in files.items():
                (Path(tmp) / name).write_bytes(raw)
            command = [gamma, "review", *files, "--brief", "--out", "audit"]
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


if __name__ == "__main__":
    capture(sys.argv[1], Path(sys.argv[2]))
