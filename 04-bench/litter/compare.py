"""Compare the same exported Gamma variants to the original. Never pass an owner verdict."""
from pathlib import Path
import json, shutil, subprocess, sys
from collect import digest, gamma, here, manifest, sealed

def compare(folder):
    assert digest(manifest.read_bytes())==sealed
    root=Path(folder).resolve()
    root.mkdir()
    inputs=root/"inputs"
    subprocess.run(["node","experiment.mjs","--export",inputs],cwd=here,check=True)
    cases=json.loads(manifest.read_text())["cases"]
    results={}
    for key in sorted(set(cases)-{"baseline"}):
        d=root/key
        d.mkdir()
        for name,file in (("baseline","old.gamma"),(key,"new.gamma")):
            shutil.copyfile(inputs/(name+".gamma"),d/file)
            assert digest((d/file).read_bytes())==cases[name]["gamma"]
        command=["review","old.gamma","new.gamma","--out","audit"]
        proc=subprocess.run([gamma,*command],cwd=d,capture_output=True,timeout=240)
        (d/"review.txt").write_bytes(proc.stdout)
        assert not proc.stderr,proc.stderr
        raw=(d/"audit/report.json").read_bytes()
        report=json.loads(raw)
        assert report["schema"]==1 and report["files"]==command[1:3]
        e=report["evidence"]
        status=report["status"]
        assert proc.returncode==dict(preserved=0,changed=1,unverified=2,review=1,incompatible=1)[status]
        evidence=[]
        if status=="preserved":
            proof=e["proof"]
            assert proof["status"]=="proved" and proof["enforcement"]=="included"
            assert "freshDecisionEquivalence" in proof["proven"]
            evidence.append("freshDecisionEquivalence")
        if status=="changed":
            for k in ("proof","search","sourceReplay","upgrade","guardHistories","validatorHistories","migrationHistory"):
                if (e.get(k) or {}).get("change"):
                    evidence.append(k)
            if any(t.get("change") for t in (e.get("boundReplay") or {}).get("trials",[])):
                evidence.append("boundReplay")
            cutoff=e.get("cutoffPair") or {}
            if cutoff.get("status")=="changed" and any(
                len(t["before"][k])!=len(t["after"][k]) for t in cutoff["trials"] for k in ("requests","calls")
            ):
                evidence.append("cutoffPair")
            assert evidence
        if status=="incompatible":
            assert e["compatibility"]["status"]=="incompatible"
        results[key]=dict(status=status,evidence=evidence)
        print(key,status,evidence,flush=True)
    (root/"pairs.json").write_text(json.dumps(results,indent=2)+"\n")

if __name__=="__main__":
    assert __debug__
    compare(sys.argv[1])
