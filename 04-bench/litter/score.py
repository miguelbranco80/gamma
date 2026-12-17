"""Check every archived report, score the readers and keep the host separate."""
from collections import Counter, defaultdict
from pathlib import Path
import json, sys
from collect import digest, here, manifest, sealed

assert __debug__
study=json.loads((Path(sys.argv[1]) if len(sys.argv)>1 else here/"0aa5f9a.json").read_text())
assert digest(manifest.read_bytes())==sealed==study["frozen"]
data=json.loads(manifest.read_text())
for name,sha in data["inputs"].items():
    assert digest((here/name).read_bytes())==sha
assert study["brief"]==data["inputs"]["BRIEF.md"]
assert study["command"]=="gamma review main.gamma --brief"
cases=data["cases"]
keys=set(cases)-{"baseline"}
assert keys==set(study["reports"])
groups=defaultdict(list)
for key,item in study["reports"].items():
    raw=("\n".join(item["text"])+"\n").encode()
    assert digest(raw)==item["sha256"] and item["exit"] in (0,1,2)
    assert item["text"][0].split()[1:]==["main.gamma"]
    groups[raw].append(key)
print("Distinct reports",len(groups))
print("Identical groups",[ids for ids in groups.values() if len(ids)>1])
host={k for k in keys if cases[k]["edit"]["file"]!="cleanup.gamma"}
changed={k for k in keys-host if cases[k]["failedScenarios"]}
matching=keys-host-changed
for key in host:
    assert cases[key]["gamma"]==cases["baseline"]["gamma"]
assert len(study["readers"])==2
for i,votes in enumerate(study["readers"],1):
    assert set(votes)==keys and set(votes.values())<={"violates","supports","unknown"}
    flagged={key for key,v in votes.items() if v=="violates"}
    print("Reader",i,"flagged",sorted(flagged),"missed Gamma departures",sorted(changed-flagged))
    print("Matching versions flagged",sorted(matching&flagged))
for label,rows in [("Gamma departures",changed),("Matching scenarios",matching),("Adapter only",host)]:
    print(label,len(rows),"failed scenarios",sum(cases[k]["failedScenarios"] for k in rows))
    if "pairs" in study:
        assert set(study["pairs"])==keys
        print("  pair verdicts",dict(Counter(study["pairs"][k]["status"] for k in rows)))
