"""Apply single-line faults in disposable builds. Require the intended witness."""
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(sys.argv[1]).resolve()
here = Path(__file__).resolve().parent
types = here.parents[1] / "node_modules/@types"

# Each check runs against both decision implementations. Fail on build errors,
# unexpected diagnostics and accidental edits to more than one source location.
shared = [
    ("amount-in-db", "host.ts", "JSON.stringify(items)",
     'JSON.stringify(d.effect === "Pay" ? [{...job, net: job.net + 1}] : items)', "payment log"),
    ("amount-at-send", "host.ts", "return (JSON.parse(String(row.body)) as Job[])[0];",
     'const j = (JSON.parse(String(row.body)) as Job[])[0]; return effect === "Pay" ? {...j, net: j.net + 1} : j;',
     "bank calls"),
    ("reverse-batch", "host.ts", "[job, this.read(other(i))!]",
     "[this.read(other(i))!, job]", "stored batch"),
    ("restore-peer", "host.ts", "this.save(old);",
     "this.save({ ...old, head: old.head === 1 ? 2 : 1 });", "wrong head after restore"),
    ("forget-posting", "host.ts", 'evidence.posting !== job.posting || ', "", "wrong posting"),
    ("early-status", "host.ts", "api === 2 && job.posting", "job.posting", "legacy projection"),
    ("mislabel-entry", "providers.ts", "entry: String(row.entry)",
     """entry: 'entry/[2,"same"]'""", "current projection"),
    ("unchanged", "host.ts", "net: gross - fee(gross)", "net: gross + 0 - fee(gross)", None),
]
application = {
    "native": ("decisions.ts", 'answer("Looking", "Lookup")', 'answer("Looking", "Pay")'),
    "table": ("core.rs", "Looking, Keep, Lookup)", "Looking, Keep, Pay)"),
}

def run(name, source, old, new, expected, engines):
    folder = root / name
    folder.mkdir()
    for src in [*here.glob("*.ts"), here / "core.rs", here / "tsconfig.json"]:
        shutil.copy(src, folder)
    (folder / "package.json").write_text('{"type":"module"}')
    target = folder / source
    text = target.read_text()
    if text.count(old) != 1:
        raise ValueError((source, old))
    target.write_text(text.replace(old, new))
    subprocess.run(["tsc", "-p", "tsconfig.json", "--typeRoots", str(types)], cwd=folder, check=True)
    graph = root / "graph"
    if source == "core.rs":
        subprocess.run(["rustc", "--edition=2021", "-A", "dead_code", "core.rs"], cwd=folder, check=True)
        graph = folder / "graph"
        graph.write_bytes(subprocess.check_output([folder / "core"]))
    for engine in engines:
        cmd = ["node", "trial.ts", str(graph), str(folder / engine), engine, "witness"]
        result = subprocess.run(cmd, cwd=folder, text=True, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, timeout=30)
        (folder / (engine + ".log")).write_text(result.stdout)
        if expected is None:
            if result.returncode:
                raise RuntimeError(result.stdout)
        elif result.returncode == 0 or expected not in result.stdout:
            raise RuntimeError(name + " missing diagnostic " + expected + "\n" + result.stdout)
    print(name, "+".join(engines), expected or "passed")

for change in shared:
    run(*change, ("table", "native"))
for engine, edit in application.items():
    run("pay-again-" + engine, *edit, "missing command Lookup", (engine,))
