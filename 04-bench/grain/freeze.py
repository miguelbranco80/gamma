"""Build fresh programs, run independent owner tests, freeze before collecting reviews."""
from pathlib import Path
import hashlib, json, os, subprocess, sys
from edits import apply

HERE = Path(__file__).resolve().parent
os.chdir(HERE)
GAMMA = HERE.parents[1] / 'compiler/bin/gamma'
def digest(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()

def freeze(folder):
    root=Path(folder)
    root.mkdir()
    src=Path('main.gamma').read_text()
    versions={'base': ('base','Unchanged reference.',src), **apply(src)}
    labels={}
    for name,(role,desc,code) in versions.items():
        loc=root/name
        loc.mkdir()
        file=loc/'main.gamma'
        file.write_text(code)
        subprocess.run([GAMMA,'build',file,loc/'generated.ts','--local'],check=True,
                       stdout=subprocess.DEVNULL)
        labels[name]={'role':role,'edit':desc,'sha256':digest(file)}
    summary=json.loads(subprocess.check_output(['node','oracle.mjs',root,*versions]))
    total=summary['scenarios']
    assert total==98
    for name,n in summary['totals'].items():
        entry=labels[name]
        assert (entry['role'] in ('base','same'))==(n==0), (name,entry,n)
        entry['affected']=n
        entry['differences']=digest(root/name/'differences.json')
        entry['first_example']=next((d['id'] for d in json.loads((root/name/'differences.json').read_text())),None)
    assert set(summary['totals'])==set(versions)
    files={x:digest(x) for x in ('owner.md','main.gamma','cases.sql','oracle.mjs','edits.py','freeze.py')}
    manifest={'gamma':'6edf182','scenarios':total,'inputs':files,'expected':digest(root/'expected.json'),'applications':labels}
    frozen=root/'freeze.json'
    with frozen.open('x') as out:
        json.dump(manifest,out,indent=2,sort_keys=True)
        out.write('\n')
    print('Owner comparisons',summary)
    print('Frozen SHA256',digest(frozen))

if __name__=='__main__':
    assert __debug__
    freeze(sys.argv[1])
