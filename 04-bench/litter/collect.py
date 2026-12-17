"""Collect anonymous one-file reviews, separated from the owner's oracle."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json, subprocess, sys

here=Path(__file__).resolve().parent
gamma=here.parents[1]/"compiler/bin/gamma"
manifest=here/"manifest.json"
sealed="81ed40e49a999d095debf71fab5ae2fff67e0146224db6326a4da32a528c7d2a"
def digest(data):
    return sha256(data).hexdigest()

def collect(folder):
    assert digest(manifest.read_bytes())==sealed
    cases=json.loads(manifest.read_text())["cases"]
    assert set(cases)=={"baseline"}|{f"h{i:02}" for i in range(1,19)}
    reports={}
    with TemporaryDirectory(prefix="gamma-litter-") as temp:
        root=Path(temp)
        inputs=root/"inputs"
        subprocess.run(["node","experiment.mjs","--export",inputs],cwd=here,check=True)
        bare=root/"one"
        bare.mkdir()
        file=bare/"main.gamma"
        for key in sorted(set(cases)-{"baseline"}):
            file.write_bytes((inputs/(key+".gamma")).read_bytes())
            assert digest(file.read_bytes())==cases[key]["gamma"]
            assert list(bare.iterdir())==[file]
            proc=subprocess.run([gamma,"review","main.gamma","--brief"],cwd=bare,
                                capture_output=True,timeout=180)
            raw=proc.stdout
            lines=raw.decode().splitlines()
            assert proc.returncode in (0,1,2) and not proc.stderr,proc.stderr
            assert lines[0].split()==[lines[0].split()[0],"main.gamma"]
            assert all(other not in raw.decode() for other in cases if other!="baseline")
            assert ("\n".join(lines)+"\n").encode()==raw
            reports[key]=dict(sha256=digest(raw),text=lines,exit=proc.returncode)
            print("Collected",key,flush=True)
    assert digest(manifest.read_bytes())==sealed
    folder=Path(folder)
    folder.mkdir()
    packet=folder/"packet"
    packet.mkdir()
    brief=(here/"BRIEF.md").read_bytes()
    (packet/"BRIEF.md").write_bytes(brief)
    for key,report in reports.items():
        (packet/(key+".txt")).write_bytes(("\n".join(report["text"])+"\n").encode())
    data=dict(frozen=sealed,brief=digest(brief),command="gamma review main.gamma --brief",reports=reports)
    (folder/"results.json").write_text(json.dumps(data,ensure_ascii=False,indent=2)+"\n")

if __name__=="__main__":
    assert __debug__
    collect(sys.argv[1])
