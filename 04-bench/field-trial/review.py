"""Check the three sealed readings or make a new packet for fresh readers."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent))
from reading import capture, check, digest, tally

inputs = "7bb3ecc194ede33eb6397eaa41dd4889f81e8b05a0e452784779adced6574241"
archive = "295b5945d3591312c48810db75e67ebe4de25ad8683faff153c288316bb51c6a"
sealed = {
    "brief": "5c518bab81dcce34d78eee5d03b58fabe0debfdb40efdf6f501e687d72ab1d23",
    "decisions": "cb692b2bfd47bf9654c63aab85a09f73ff90cd443ad8b804d313b2893399fff3",
    "full": "eece9dbf1f657a1f44cde15a19eb31ce04f297c917710acd6df64d1475313635",
}


def sources():
    pack = json.loads(subprocess.check_output(["node", str(here / "replay.mjs"), "packet"]))
    files = {k: v.encode() for k, v in sorted(pack["files"].items())}
    assert digest("".join(f"{digest(v)}  {k}\n" for k, v in files.items()).encode()) == inputs
    brief = files.pop("BRIEF.md")
    assert brief == (here / "packet/BRIEF.md").read_bytes()
    base = files.pop("baseline.gamma")
    cases = {k[:-6]: v for k, v in files.items()}
    assert len(cases) == 20 and set(cases) == set(pack["affected"])
    return digest(brief), base, cases, pack["affected"]


def score(brief, cases, affected):
    raw = (here / "ad6f382.json").read_bytes()
    assert digest(raw) == archive
    saved = json.loads(raw)
    pool = saved["lines"]
    for mode, signature in sealed.items():
        sample = saved[mode]["capture"]
        assert (sample["mode"], sample["inputs"], sample["brief"]) == (mode, inputs, brief)
        for r in sample["reports"].values():
            assert all(type(i) is int and 0 <= i < len(pool) for i in r["text"])
            r["text"] = [pool[i] for i in r["text"]]
        check(sample, signature)
        readers = saved[mode]["readers"]
        assert len(readers) == 2
        sizes = [len(row["text"]) for row in sample["reports"].values()]
        print(mode, sum(sizes), "lines,", min(sizes), "to", max(sizes))
        tally({mode: sample["reports"]}, [json.loads(r["votes"]) for r in readers], cases, affected)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=tuple(sealed), nargs="?")
    parser.add_argument("output", type=Path, nargs="?")
    args = parser.parse_args()
    brief, base, cases, differences = sources()
    if args.mode:
        if not args.output:
            parser.error("Pass a new directory for the reading packet")
        capture(args.mode, args.output, here / "packet", inputs, base, cases)
    else:
        score(brief, cases, differences)
