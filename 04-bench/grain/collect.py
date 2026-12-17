"""Read a precommitted manifest and produce a reader-only package."""
from pathlib import Path
import json, shutil, subprocess, sys
from freeze import HERE, GAMMA, digest

def collect(folder, output, required):
    root=Path(folder)
    dest=Path(output)
    frozen=root/'freeze.json'
    def validate():
        assert digest(frozen)==required
        manifest=json.loads(frozen.read_text())
        for file,key in manifest['inputs'].items():
            assert digest(file)==key
        assert digest(root/'expected.json')==manifest['expected']
        for key,entry in manifest['applications'].items():
            assert digest(root/key/'main.gamma')==entry['sha256']
            assert digest(root/key/'differences.json')==entry['differences']
        return manifest
    manifest=validate()
    assert not dest.exists()
    batch=root/'inspection'
    batch.mkdir()
    bare=batch/'single'
    bare.mkdir()
    log={'frozen':required,'command':'gamma review main.gamma --brief','reports':{}}
    for key,entry in manifest['applications'].items():
        if key=='base':
            continue
        shutil.copyfile(root/key/'main.gamma',bare/'main.gamma')
        assert list(bare.iterdir())==[bare/'main.gamma']
        assert digest(bare/'main.gamma')==entry['sha256']
        proc=subprocess.run([GAMMA,'review','main.gamma','--brief'],capture_output=True,cwd=bare,timeout=180)
        txt=batch/(key+'.txt')
        txt.write_bytes(proc.stdout)
        (batch/(key+'.err')).write_bytes(proc.stderr)
        assert proc.stdout, proc.stderr
        log['reports'][key]={'sha256':digest(txt),'exit':proc.returncode,'bytes':len(proc.stdout),'stderr_bytes':len(proc.stderr)}
        print(key,proc.returncode,len(proc.stdout),len(proc.stderr),flush=True)
    assert validate()==manifest
    (batch/'results.json').write_text(json.dumps(log,indent=2)+'\n')
    dest.mkdir()
    shutil.copyfile('owner.md',dest/'owner.md')
    for key,item in log['reports'].items():
        name=key+'.txt'
        shutil.copyfile(batch/name,dest/name)
        assert digest(dest/name)==item['sha256']
    assert digest(dest/'owner.md')==manifest['inputs']['owner.md']
    print('Blind packet',dest.resolve(),flush=True)

if __name__=='__main__':
    assert __debug__
    collect(*sys.argv[1:])
