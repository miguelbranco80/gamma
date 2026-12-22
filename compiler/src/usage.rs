//! Shared synopsis for top-level and per-command help.
use std::process;

const COMMANDS: &[(&str, &str, &str)] = &[
    ("new", "[--machine] <new-directory>",
     "Create a task that recovers a lost reply or use --machine for caller events and explicit states.\nChoose a fresh directory. Inside it run npm start and npm test.\nRequires Node 24 with npm and gamma on PATH. No package install is needed."),
    ("ci", "<file.gamma> [--test file.test.gamma] [--peer other.gamma] [--require NAME] [--out DIR | --recheck DIR] [--json]",
     "Require owner checks and execute the matching scenarios on SQLite. Accepts the verification core options. Programs use a sibling FILE.test.gamma by default. Pure loops have no scenarios."),
    ("test", "<file.test.gamma> [--json]",
     "Run executable scenarios against the generated program and a fresh SQLite database per order. Requires Node 24."),
    ("check", "<file.gamma>",
     "Check syntax, types and obligations without running the program.\nTry gamma check main.gamma. Use verify for model checking."),
    ("explain", "<file.gamma> [state]",
     "Inspect saved states, sends and reply handlers with source locations.\nTry gamma explain main.gamma Printing in a new parcel desk."),
    ("build", "<file.gamma> <out.ts> [--local | --runtime-import <specifier>]",
     "Generate TypeScript. Use --local for a project outside the checkout.\nDefault import: @gamma/runtime. Rebuild --local bindings after moving the project.\nExample: gamma build main.gamma generated.ts --local"),
    ("run", "<task.gamma> --db <file> --adapters <module> [--writer <file.gamma>] [--manual]",
     r#"Serve a keyed task with a public view. The adapter must export createAdapters({ db }).
Read one JSON command per line. EOF closes the service. Keep this local channel private.
The trusted caller supplies scope and id. The service derives the task key.
With --manual, step drives one sweep and flush starts a local batch.

From the task starter run
  gamma run main.gamma --db jobs.sqlite --adapters adapters.mjs --manual

After ready, send each line. Use a fresh id with a new request.
{"op":"submit","scope":"shop","id":"11","args":{"parcel":"P42"}}
{"op":"step"}
{"op":"step"}
{"op":"status","scope":"shop","id":"11","view":"v1"}
{"op":"step"}
{"op":"status","scope":"shop","id":"11","view":"v1"}

To request cancellation during a cancellable wait send
{"op":"cancel","scope":"shop","id":"11"}

For explicit machines see gamma new --machine pickup."#),
    ("verify", "<file.gamma> [--automatic | --core [--peer <other.gamma>] [--temporal [--joint]] [--lean] [--recheck DIR]] [--policy <file.policy>] [--outcomes <file.json>] [--fixed-window Interface.operation=6d] [--require NAME] [--json] [--out NEW_DIR]",
     "Check the finite TLA+ model with Java and TLC. From the checkout install TLC with npm run tools:tlc. Also checks a sibling <file>.outcomes.json or an explicit --outcomes file with Node 24 and SQLite. Repeat --require for each Inv_, Live_, Reach_, Outcome_, Resume_ or LeanConcat_ name. Resume_EVENT checks recovery after a negative lookup. A fixed window checks the first safe_until and every reuse of that deadline in one instance. Repeat for distinct operations. LeanConcat_FIELD requires Lean 4.22.0 to prove a named string equation at all its send sites.\nIn the TLC profile only BOUNDED passes a requested claim. UNVERIFIED means a check could not be established.\nUse --automatic alone with --json or --out to inspect paths without a claim. ANALYZED means inspection completed. It omits owner rules and companion files.\nUse --out with a new directory to keep report.json, the model, tlc.log and witness logs.\nExample: gamma verify main.gamma --policy main.policy --require Inv_check_first --require Reach_can_print\nExperimental --core runs checked induction and SQLite replay with Node 24 and Z3. Use --peer for the other endpoint of a local call. With --peer or --temporal, add --lean for Lean 4.22.0 proofs of recorded queue histories or decision table bounds. Repeat --require for Inv_NAME, Reach_NAME, calculations or individual question IDs from --json. MET applies to those requests only. --out keeps the portable program, SMT queries and synthetic histories. Repeat the same check with --recheck DIR in place of --out to reproduce saved evidence. Add --temporal to run TLC on a finite schedule, with --monotone-time to assume nondecreasing clock samples. With --peer and --temporal use --joint to connect two tasks and one worker. Require joint/flush or joint/drain on the shared schedule. Only joint/service/ adds strong fairness of publication. Add --fifo 1..4 for a bounded queue of deferred caller inputs. Require model/Live_NAME or model/termination for that schedule only. Under --temporal, peak/Interface.operation/N requires a table upper bound of N and a matching SQLite count. This profile runs separately from the ordinary verification and outcomes gates."),
    ("review", "<program.gamma> [candidate.gamma] [--recover [--peer file.gamma]] [--brief | --decisions] [--json] [--out NEW_DIR]",
     "Inspect one program or compare it to a candidate without writing assertions.\n--brief selects a few findings. --decisions groups checked rules by state for one file without --recover. Exit codes and saved reports are unchanged. --json takes precedence. Requires the same tools as verify --automatic.\nOne file can report ANALYZED even when loops exist. REVIEW can flag requests that cannot pass the executable guards together. Two files require compatible declarations and proved equal fresh behavior for PRESERVED. REVIEW also highlights changes in model or source evidence.\nDeclared invariants, liveness and witnesses get a separate bounded check on the candidate. Changed declarations and assumptions need review.\nA difference can be intentional. UNVERIFIED blocks the check. External policies, companion files and live services require separate checks.\n--recover interrupts disposable workers with generated inputs on the candidate. Select its local partner with --peer file.gamma. Peer changes are outside the comparison. No real service is contacted."),
    ("recover", "<file.gamma> [--peer file.gamma] [--json] [--out NEW_DIR]",
     "Interrupt disposable SQLite workers and reopen the data. Compare ordinary and deduplicating sample recipients.\nSAMPLED reports observations and coverage gaps. No external service is contacted. Local ports use a matching Gamma file alongside the program or an explicit --peer. One caller per Writer batch.\nSupply a new directory with --out for report.json."),
    ("refine", "<previous.gamma> <candidate.gamma> [--decisions-only] [--require-migration] [--json] [--out NEW_DIR]",
     "Check equality of fresh decisions and runtime guards by normalization. Changed scalar calculations can use Z3.\nPROVED covers the reported decision scope. CHANGED replays a difference. UNVERIFIED covers other changes or inconclusive results.\nUse --decisions-only to exclude runtime enforcement. Use --require-migration to also require a direct, typed copy for every saved state of the previous version. Check declared protocol compatibility separately with compat."),
    ("compare", "<previous.gamma> <candidate.gamma> [--enforced] [--depth N] [--limit N] [--elapsed-ms N] [--replay N] [--revisits N] [--require CLASS] [--json] [--out NEW_DIR]",
     "Search for a changed result, view, command or timer under the same generated inputs.\n--revisits N tries earlier inputs suggested by later comparisons. Default 32, zero disables this step.\nUse --require all or select init,events,replies,recovery,timers,defer,sends,emits,local,views,terminal.\nSAMPLED finds no difference in those cases. CHANGED gives a difference. UNVERIFIED covers incomplete checks.\nFresh comparisons omit owner rules by default. Use --enforced to keep runtime guards, and compat for saved protocols."),
    ("compat", "<previous.gamma> <candidate.gamma> [--json]",
     "Compare declared schemas, public views, pending commands and their handlers across releases."),
    ("audit", "<outcomes.json> <history.json> [--require Outcome_NAME] [--json]",
     "Check authorized requests, recipient commits and caller results. Only MATCHED exits zero. Incomplete evidence is INCONCLUSIVE."),
    ("observe", "<task.gamma> --contract <promises.json> [--json] [--out NEW_DIR]",
     "Check a keyed task's public views, cancellation and next operations on the supplied examples."),
    ("compose", "<task.gamma> --writer <file.gamma> --model <pair.json> [--independent] [--require NAME] [--json] [--out NEW_DIR]",
     "Check two sampled callers and their worker with TLC. Replay required histories in SQLite.\nUse --independent to give each caller its own store and worker."),
    ("tla", "<file.gamma> <out_dir>",
     "Generate a TLA+ module and configuration. Use verify to run TLC and explain counterexamples."),
    ("lean", "<file.gamma> <function> | --enforce External.operation | --argument External.method.parameter[.field]",
     "Export a pure function, a request predicate or a task argument to standard output.\nThe command prints a Lean definition. Run Lean separately to check theorems."),
];

pub fn print_usage() {
    eprintln!(
        "gamma {} — standalone compiler and verification tools",
        env!("CARGO_PKG_VERSION")
    );
    eprintln!("\nStart with gamma new my-desk. See gamma <command> --help for details.\n");
    for (name, args, _) in COMMANDS {
        eprintln!("  gamma {name} {args}");
    }
}

pub fn command(name: &str) {
    if let Some((_, args, text)) = COMMANDS.iter().find(|(cmd, _, _)| *cmd == name) {
        println!("gamma {name} {args}\n\n{text}");
    } else {
        eprintln!("Unknown command {name}. Run gamma --help.");
        process::exit(2);
    }
}
