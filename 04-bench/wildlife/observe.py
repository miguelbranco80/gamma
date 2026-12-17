"""Rebuild the anonymous reports or compare them with the original Gamma code."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import shutil
import subprocess
import sys

here = Path(__file__).resolve().parent
gamma = here.parents[1] / "compiler/bin/gamma"
manifest = here / "frozen.json"
sealed = "7c066b4bf314d7df9732b851adbd97374017537447e49b6dc7477fe380d0245d"


def digest(data):
    return sha256(data).hexdigest()


def measure(mode, output):
    assert mode in ("brief", "pair", "full")
    assert digest(manifest.read_bytes()) == sealed
    ids = json.loads(manifest.read_text())["results"]
    reports = {}
    with TemporaryDirectory(prefix="gamma-crossings-") as temp:
        source = Path(temp) / "programs"
        subprocess.run(["node", "run.mjs", "export", source], cwd=here, check=True)
        for key in sorted(set(ids) - {"base"}):
            folder = Path(temp) / key
            folder.mkdir()
            files = {"main.gamma": key} if mode != "pair" else {"old.gamma": "base", "new.gamma": key}
            for file, label in files.items():
                data = (source / label / "crossing.gamma").read_bytes()
                assert digest(data) == ids[label]["gamma"]
                (folder / file).write_bytes(data)
            assert set(p.name for p in folder.iterdir()) == set(files)
            args = ["review", *files, "--out", "audit"]
            if mode == "brief":
                args.append("--brief")
            proc = subprocess.run([gamma, *args], cwd=folder, capture_output=True, timeout=240)
            assert proc.returncode in (0, 1, 2) and not proc.stderr, proc.stderr
            report = json.loads((folder / "audit/report.json").read_text())
            assert report["schema"] == 1 and report["files"] == list(files)
            raw = proc.stdout
            lines = raw.decode().splitlines()
            assert ("\n".join(lines)+"\n").encode() == raw
            assert lines[0].split()[0] == report["status"].upper()
            assert all(other not in raw.decode() for other in ids if other != "base")
            if mode != "brief":
                shutil.move(str(folder), output / key)
                (output / key / "review.txt").write_bytes(raw)
            info = dict(status=report["status"], exit=proc.returncode)
            if mode == "brief":
                info.update(text=lines, sha256=digest(raw))
            reports[key] = info
            print("Collected", key, flush=True)
    assert digest(manifest.read_bytes()) == sealed
    if mode == "brief":
        packet = output / "packet"
        packet.mkdir()
        brief = (here / "BRIEF.md").read_bytes()
        assert digest(brief) == json.loads(manifest.read_text())["sources"]["BRIEF.md"]
        (packet / "BRIEF.md").write_bytes(brief)
        for key, item in reports.items():
            (packet / (key + ".txt")).write_text("\n".join(item["text"]) + "\n")
    result = {"frozen": sealed, "mode": mode, "reports": reports}
    (output / "results.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    choice, target = sys.argv[1:]
    destination = Path(target).resolve()
    destination.mkdir()
    measure(choice, destination)
