//! One program, optional owner policy and a bounded verification report. Unknown coverage and
//! infrastructure errors both block the build. Only a complete run passes.
mod coverage;
pub(crate) mod terms;
mod declared;
mod evaluations;
mod forward;
pub(crate) use forward::exchange_terms;
pub(crate) use forward::{batch_moves, check_release_keys};
mod outcomes;
mod policy;
mod projection;
pub(crate) use projection::view_copies::{
    literals as view_constants, options as view_options, read as view_copies, text as view_text,
};
mod report;
mod tlc;
mod witness_source;
mod witness_replay;

use crate::ast::ContractItem;
use crate::checker::{Checker, Diagnostic};
use crate::codegen_tla::{self, Location};
use crate::decision::Module;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

// Project ordinary runtime code before attaching any independent policy.
// Use the same checked contract AST and witness vocabulary as verification.
pub(crate) fn core_plan(
    module: &Module,
    input: &str,
    args: &[String],
    sources: &[(String, String)],
) -> Result<String, String> {
    let label = Path::new(input).file_name().and_then(|s| s.to_str()).unwrap_or(input);
    let files = sources.iter()
        .map(|(name, text)| format!("[{},{}]", crate::json::string(name), crate::json::string(text)))
        .collect::<Vec<_>>()
        .join(",");
    if module.program.functions.iter().any(|f| f.iteration.is_some()) {
        if !args.is_empty() {
            return Err("machine options do not apply to local loops".into());
        }
        let source = crate::codegen_ts::emit_typescript(module, label, "@gamma/runtime");
        let loops = terms::loops(&module.program.functions)?;
        let source = crate::json::string(&source);
        return Ok(format!(r#"{{"sources":[{files}],"plan":{{"source":{source},"loops":{loops}}},"checks":[]}}"#));
    }
    let plan = crate::refine::induction_plan(module, label)?;
    let mut program = module.program.clone();
    let mut base = 0;
    let mut policy_text = "null".to_owned();
    let options = Options::parse(args)?;
    if options.json
        || options.automatic
        || options.out.is_some()
        || options.outcomes.is_some()
        || !options.required.is_empty()
    {
        return Err("expected policy or window options".into());
    }
    if let Some(ref file) = options.policy {
        let source =
            fs::read_to_string(file).map_err(|e| format!("cannot read policy {file}: {e}"))?;
        base = program.spec.as_ref().map_or_else(|| sources[0].1.lines().count() + 1, |s| s.end());
        let policy = policy::Policy {
            file: file.clone(),
            source,
            base,
        };
        policy.attach(&mut program).map_err(|d| d.to_string())?;
        if let Some(d) = Checker::check(&program).first() {
            return Err(d.to_string());
        }
        policy_text = crate::json::string(&policy.source);
    }
    let windows = options
        .windows
        .iter()
        .map(|w| {
            format!(
                r#"{{"operation":{},"duration":{}}}"#,
                crate::json::string(&w.operation),
                w.duration
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    let spec_base = program.spec.as_ref().map_or(0, |s| s.base);
    let items = declared::terms(program.contract.as_ref());
    let checks = terms::commits(&program.checks)?;
    let resources = codegen_tla::resource_inventory(module.program);
    let exchanges = crate::refine::guard_inventory(module.program)?;
    Ok(format!(
        r#"{{"sources":[{files}],"plan":{plan},"checks":{checks},"resources":{resources},"exchanges":{exchanges},"windows":[{windows}],"items":{items},"policy":{policy_text},"offset":{base},"specBase":{spec_base}}}"#
    ))
}

struct Options {
    json: bool,
    automatic: bool,
    out: Option<PathBuf>,
    policy: Option<String>,
    outcomes: Option<String>,
    required: Vec<String>,
    windows: Vec<coverage::Window>,
}

impl Options {
    fn parse(args: &[String]) -> Result<Self, String> {
        let mut opts = Self {
            json: false,
            automatic: false,
            out: None,
            policy: None,
            outcomes: None,
            required: vec![],
            windows: vec![],
        };
        let mut rest = args.iter();
        while let Some(arg) = rest.next() {
            let mut value = || {
                rest.next()
                    .filter(|s| !s.starts_with("--"))
                    .ok_or_else(|| format!("missing value for {arg}"))
            };
            match arg.as_str() {
                "--json" => opts.json = true,
                "--automatic" if !opts.automatic => opts.automatic = true,
                "--out" if opts.out.is_none() => opts.out = Some(PathBuf::from(value()?)),
                "--policy" if opts.policy.is_none() => opts.policy = Some(value()?.clone()),
                "--outcomes" if opts.outcomes.is_none() => opts.outcomes = Some(value()?.clone()),
                "--require" => opts.required.push(value()?.clone()),
                "--fixed-window" => {
                    let rule = coverage::Window::parse(value()?)?;
                    if opts.windows.iter().any(|w| w.operation == rule.operation) {
                        return Err(format!("duplicate window for {}", rule.operation));
                    }
                    opts.windows.push(rule);
                }
                _ => return Err(format!("invalid verification option {arg}")),
            }
        }
        if opts.automatic && (opts.policy.is_some() || opts.outcomes.is_some() || !opts.required.is_empty() || !opts.windows.is_empty()) {
            return Err("--automatic checks the machine alone".into());
        }
        Ok(opts)
    }
}

struct Trace {
    action: String,
    location: Option<Location>,
    state: Option<String>,
    snapshot: Option<coverage::State>,
}

struct Witness {
    name: String,
    line: usize,
    status: &'static str,
    source_check: Option<witness_source::Check>,
    term: String,
    sample: Option<witness_replay::Sample>,
    require_example: bool,
    trace: Vec<Trace>,
}

struct Report<'a> {
    file: &'a str,
    source: String,
    spec: Option<crate::ast::SpecFile>,
    policy: Option<policy::Policy>,
    preservation: Option<coverage::Preservation>,
    status: &'static str,
    diagnostics: Vec<Diagnostic>,
    items: Option<String>,
    commit_checks: Option<String>,
    claims: Vec<(String, usize)>,
    witnesses: Vec<Witness>,
    enforced: Vec<(String, String, usize)>,
    requested_sends: BTreeSet<String>,
    agreements: Vec<forward::Agreement>,
    assumptions: Vec<(String, String, usize)>,
    fairness: Vec<String>,
    distinct: Option<usize>,
    deferred_timers: bool,
    coverage: Option<coverage::Coverage>,
    automatic: Option<coverage::Automatic>,
    lineage: Option<forward::Lineage>,
    windows: Vec<coverage::Window>,
    projection: projection::Projection,
    trace: Vec<Trace>,
    replay: String,
    failed: Option<String>,
    violation: Option<(String, witness_replay::Sample)>,
    violation_source: Option<witness_source::Check>,
    tlc: Option<String>,
    control_status: Option<&'static str>,
    outcome_json: Option<String>,
    outcome_summary: Option<String>,
    evaluations: Option<evaluations::Checks>,
}

impl Report<'_> {
    fn issue(&mut self, code: &'static str, line: usize, message: String) {
        self.diagnostics.push(Diagnostic {
            code,
            line,
            message,
            help: None,
        });
    }

    fn check(&mut self, opts: &Options, mode: Mode) -> Result<(), String> {
        let path = Path::new(self.file);
        let mut program = match crate::load_program_recursive(path, &mut BTreeSet::new()) {
            Ok(p) => p,
            Err(e) => {
                self.status = "invalid";
                self.issue("E0001", 0, e);
                return Ok(());
            }
        };
        self.spec = program.spec.clone();
        if let Some(f) = program.functions.iter().find(|f| f.iteration.is_some()) {
            self.status = "invalid";
            self.issue("E0741", f.line, "use `gamma verify FILE --core` for local loops".into());
            return Ok(());
        }
        if mode == Mode::Normal && !program.checks.is_empty() && !opts.automatic {
            self.status = "invalid";
            self.issue("E0741", program.checks[0].line,
                "use `gamma verify FILE --core` to verify commit checks".into());
            return Ok(());
        }
        if mode != Mode::Normal {
            self.items = Some(declared::inventory(program.contract.as_ref()));
        }
        let mut omitted = (0, 0);
        if opts.automatic {
            if !program.checks.is_empty() {
                self.commit_checks = Some(terms::commits(&program.checks)?);
            }
            if let Some(contract) = program.contract.take() {
                omitted.0 = contract.items.len();
                omitted.1 = contract.items.iter().filter(|i| matches!(i, ContractItem::Enforce(_))).count();
            }
        }
        self.source = fs::read_to_string(path).map_err(|e| e.to_string())?;
        let original = opts.policy.as_ref().map(|_| program.clone());
        if let Some(file) = &opts.policy {
            self.diagnostics = Checker::check(&program);
            if !self.diagnostics.is_empty() {
                self.status = "invalid";
                return Ok(());
            }
            let source = fs::read_to_string(file).map_err(|e| format!("cannot read policy {file}: {e}"))?;
            if let Some(out) = &opts.out {
                fs::write(out.join("owner.policy"), &source).map_err(|e| e.to_string())?;
            }
            let base = self.spec.as_ref().map_or_else(|| self.source.lines().count() + 1, |s| s.end());
            let policy = policy::Policy { file: file.clone(), source, base };
            let result = policy.attach(&mut program);
            self.policy = Some(policy);
            if let Err(e) = result {
                self.status = "invalid";
                self.diagnostics.push(e);
                return Ok(());
            }
        }
        if let Some(contract) = &program.contract {
            for item in &contract.items {
                match item {
                    ContractItem::Invariant { name, line, .. } => {
                        self.claims.push((format!("Inv_{name}"), *line))
                    }
                    ContractItem::Liveness { name, line, .. } => {
                        self.claims.push((format!("Live_{name}"), *line))
                    }
                    ContractItem::Witness { name, line, formula } => {
                        self.witnesses.push(Witness {
                            term: witness_replay::term(formula), sample: None,
                            require_example: opts.required.iter().any(|r| r.strip_prefix("Example_") == Some(name.as_str())),
                            name: format!("Reach_{name}"), line: *line, status: "unverified", source_check: None, trace: vec![],
                        })
                    }
                    ContractItem::FairCall { operation, line } => {
                        let description = if operation.contains("::") {
                            "A continuously enabled handler for this remote reply eventually runs."
                        } else {
                            "A continuously enabled local reply eventually arrives."
                        };
                        self.assumptions.push((format!("fair {operation}"), description.into(), *line))
                    }
                    ContractItem::Enforce(rule) => {
                        self.enforced.push((rule.name.clone(), rule.target(), rule.line))
                    }
                    ContractItem::Assumes { name, text, line } => {
                        self.assumptions.push((name.clone(), text.clone(), *line))
                    }
                }
            }
        }
        self.diagnostics = Checker::check(&program);
        if !self.diagnostics.is_empty() {
            self.status = "invalid";
            return Ok(());
        }
        if mode == Mode::Inventory {
            self.status = "inventory";
            return Ok(());
        }
        if mode == Mode::Candidate && self.claims.is_empty() && self.witnesses.is_empty() {
            self.status = "no-claims";
            return Ok(());
        }
        let module = match Module::lower(&program) {
            Ok(module) => module,
            Err(e) => {
                self.status = "invalid";
                self.diagnostics.push(e);
                return Ok(());
            }
        };
        let Some(machine) = &module.machine else {
            self.issue("E0805", 1, "verification requires a machine or task".into());
            return Ok(());
        };
        if opts.automatic {
            self.lineage = Some(forward::Lineage::read(machine, &program));
        }
        self.agreements = match forward::agreements(machine, &program, &opts.required) {
            Ok(evidence) => evidence,
            Err(d) => {
                self.diagnostics.push(d);
                return Ok(());
            }
        };
        if !opts.automatic && self.claims.is_empty() && self.witnesses.is_empty() && opts.outcomes.is_none()
            && self.windows.is_empty() && self.agreements.is_empty()
            && !opts.required.iter().any(|r| r == evaluations::REQUIREMENT) {
            self.issue(
                "E0805",
                machine.decl.line,
                "verification requires an invariant, liveness property or witness".into(),
            );
        }
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(self.file);
        let model = match codegen_tla::projected(&module, file_name, opts.automatic, omitted.0 == 0) {
            Ok(t) => t,
            Err(errors) => {
                self.diagnostics.extend(errors);
                return Ok(());
            }
        };
        self.deferred_timers = model.deferred_timers;
        self.projection = projection::Projection::read(&program, &model);
        for required in &opts.required {
            if required == evaluations::REQUIREMENT { continue; }
            if let Some(name) = required.strip_prefix("Example_") {
                if self.witnesses.iter().any(|w| w.name.strip_prefix("Reach_") == Some(name)) {
                    continue;
                }
            }
            if outcomes::requirement(required) && opts.outcomes.is_some() { continue; }
            if self.agreements.iter().any(|a| &a.name == required) { continue; }
            if !self.claims.iter().any(|(key, _)| key == required)
                && !self.witnesses.iter().any(|w| &w.name == required) {
                self.issue(
                    "E0806",
                    machine.decl.line,
                    format!("missing required claim {required}"),
                );
            }
        }
        for (key, line) in &self.claims {
            let kind = if key.starts_with("Inv_") {
                "INVARIANT"
            } else {
                "PROPERTY"
            };
            let expected = format!("{kind} {key}");
            if model.cfg.lines().filter(|s| *s == expected).count() != 1 {
                self.diagnostics.push(Diagnostic {
                    code: "E0806",
                    line: *line,
                    message: format!("missing or ambiguous claim {key} in TLC configuration"),
                    help: None,
                });
            }
        }
        if !self.diagnostics.is_empty() {
            return Ok(());
        }

        let name = &program.module_name;
        if let Some(dir) = &opts.out {
            fs::write(dir.join(format!("{name}.tla")), &model.tla).map_err(|e| e.to_string())?;
            fs::write(dir.join(format!("{name}.cfg")), &model.cfg).map_err(|e| e.to_string())?;
        }
        for w in &self.witnesses {
            let cfg = model.witnesses.get(&w.name)
                .ok_or_else(|| format!("missing configuration for {}", w.name))?;
            if let Some(dir) = &opts.out {
                fs::write(dir.join(format!("{name}.{}.cfg", w.name)), cfg).map_err(|e| e.to_string())?;
            }
        }
        self.fairness.clone_from(&model.fair_actions);
        let jar = std::env::var_os("TLC_JAR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("tools/tla2tools.jar"));
        let jar = jar
            .canonicalize()
            .map_err(|e| format!("cannot open {} ({e}). Run npm run tools:tlc from the Gamma checkout or set TLC_JAR to the absolute jar path.", jar.display()))?;
        let workspace = tlc::Workspace::new().map_err(|e| e.to_string())?;
        let outcome = workspace
            .run(&jar, name, &model, opts.out.as_deref())
            .map_err(|e| e.to_string())?;
        self.distinct = outcome.distinct;
        self.tlc = outcome
            .log
            .lines()
            .find(|l| l.starts_with("TLC2 "))
            .map(str::to_string);
        if outcome.complete {
            let graph = workspace.control(opts.out.as_deref())
                .map_err(|e| format!("no labelled control graph from TLC: {e}"))?;
            let mut checked = match coverage::check(&program, &model, &graph, outcome.distinct.unwrap_or(0),
                outcome.generated.unwrap_or(0)) {
                Ok(checked) => checked,
                Err((line, message)) => {
                    self.issue("E0819", line, message);
                    return Ok(());
                }
            };
            for w in &mut self.witnesses {
                let prefix = workspace.reach(&jar, name, &model, &w.name, opts.out.as_deref())?;
                if let Err(message) = checked.confirm(&w.name, &prefix) {
                    let line = w.line;
                    self.issue("E0819", line, message);
                    return Ok(());
                }
                if prefix.is_empty() {
                    w.status = "unreachable";
                    self.diagnostics.push(Diagnostic {
                        code: "E0814", line: w.line,
                        message: format!("no reachable state for {} in this model", w.name),
                        help: Some("Inspect the permitted inputs and the path to the required outcome.".into()),
                    });
                } else {
                    checked.summary.witness_steps += prefix.len();
                    w.trace = prefix;
                    w.status = "reached";
                }
            }
            for w in &mut self.windows {
                if let Err((line, message)) = checked.fixed_window(&model, w) {
                    self.diagnostics.push(Diagnostic { code: "E0822", line, message, help: None });
                }
            }
            if opts.automatic {
                let automatic = checked.automatic(&program, &model, omitted, self.lineage.as_ref().unwrap());
                if let Some(done) = automatic.batch_terminates() {
                    if let Err(message) = workspace.batch_terminal(&jar, name, &model, opts.out.as_deref(), &outcome, &checked, done) {
                        self.issue("E0819", machine.decl.line, message);
                        return Ok(());
                    }
                }
                self.automatic = Some(automatic);
            }
            if let Some(source) = original.as_ref().filter(|_| self.diagnostics.is_empty()) {
                match policy::preserve(source, file_name, &model, &checked, &jar, opts.out.as_deref()) {
                    Ok(summary) => self.preservation = Some(summary),
                    Err(message) => {
                        // These paths belong to the extended graph only.
                        for w in &mut self.witnesses { w.status = "unverified"; }
                        for w in &mut self.windows { w.checked = false; }
                        self.issue("E0826", machine.decl.line, format!("could not confirm policy preservation ({message})"));
                        return Ok(());
                    }
                }
            }
            self.coverage = Some(checked.summary);
            if self.diagnostics.is_empty() {
                self.status = if opts.automatic { "analyzed" } else { "bounded" };
            }
        } else if let Some(message) = &outcome.failure {
            self.trace = outcome.trace(&model);
            if model.deferred_timers && message.starts_with("Invariant DeferredTimerCapacity is violated") {
                let line = self.trace.last().and_then(|s| s.location.as_ref()).map_or(0, |l| l.line);
                let max = codegen_tla::MAX_DEFERRED_TIMERS;
                self.status = "unverified";
                self.issue("E0817", line, format!(
                    "a firing could exceed the model bound of {max} queued timers. SQLite retains the full FIFO."
                ));
                return Ok(());
            }
            self.status = "counterexample";
            let claim = self.claims.iter().find(|(key, _)| {
                message
                    .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .any(|word| word == key)
            });
            self.failed = claim.map(|(key, _)| key.clone());
            self.issue("E0807", claim.map_or(0, |(_, n)| *n), message.clone());
            self.violation = self.sample_violation(opts, &module, file_name, &model.views);
        } else {
            return Err(outcome.error());
        }
        if opts.outcomes.is_some() {
            self.control_status = Some(self.status);
            if let Err(e) = self.check_outcomes(opts, &module, file_name, &model.routes) {
                if self.status == "bounded" { self.status = "unverified"; }
                return Err(e);
            }
        }
        self.check_witnesses(opts, &module, file_name, &model.views);
        self.sample_witnesses(&module, file_name);
        self.check_examples();
        if mode == Mode::Normal && !opts.automatic && self.status == "bounded" {
            self.check_evaluations(opts, &module, file_name);
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Normal,
    Inventory,
    Candidate,
}

pub fn run(file: &str, args: &[String]) -> i32 {
    run_with(file, args, Mode::Normal)
}

// Private to review. The old release supplies an inventory. The new
// release gets a separate ordinary TLC run for its embedded claims.
// Never let this mode disable sidecar discovery on public gamma verify.
pub fn review_declared(file: &str, args: &[String]) -> i32 {
    let (mode, rest) = match args {
        [flag, rest @ ..] if flag == "--inventory" => (Mode::Inventory, rest),
        _ => (Mode::Candidate, args),
    };
    run_with(file, rest, mode)
}

fn run_with(file: &str, args: &[String], mode: Mode) -> i32 {
    let mut opts = match Options::parse(args) {
        Ok(opts) => opts,
        Err(message) => {
            eprintln!("{message}");
            return 2;
        }
    };
    let quote = |s: &str| format!("'{}'", s.replace('\'', "'\\''"));
    if mode != Mode::Normal && (!opts.json || opts.automatic || opts.policy.is_some()
        || opts.outcomes.is_some() || !opts.required.is_empty() || !opts.windows.is_empty()) {
        return 2;
    }
    // Use the reviewed companion by default. An explicit path is also
    // useful when testing a copy of the program against the same promise.
    if mode == Mode::Normal && !opts.automatic && opts.outcomes.is_none() {
        let companion = Path::new(file).with_extension("outcomes.json");
        if !matches!(fs::symlink_metadata(&companion), Err(e) if e.kind() == std::io::ErrorKind::NotFound) {
            opts.outcomes = Some(companion.to_string_lossy().into_owned());
        }
    }
    let mut replay = match mode {
        Mode::Normal => format!("gamma verify {}", quote(file)),
        Mode::Inventory => format!("gamma __review-declared {} --inventory --json", quote(file)),
        Mode::Candidate => format!("gamma __review-declared {} --json", quote(file)),
    };
    if opts.automatic { replay.push_str(" --automatic"); }
    if let Some(outcomes) = &opts.outcomes {
        replay.push_str(&format!(" --outcomes {}", quote(outcomes)));
    }
    if let Some(policy) = &opts.policy {
        replay.push_str(&format!(" --policy {}", quote(policy)));
    }
    for rule in &opts.windows {
        replay.push_str(&format!(" --fixed-window {}={}ms", rule.operation, rule.duration));
    }
    for claim in &opts.required {
        replay.push_str(&format!(" --require {}", quote(claim)));
    }
    let mut report = Report {
        file,
        source: String::new(),
        spec: None,
        policy: None,
        preservation: None,
        status: "unverified",
        diagnostics: vec![],
        items: None,
        commit_checks: None,
        claims: vec![],
        witnesses: vec![],
        enforced: vec![],
        requested_sends: opts.required.iter().filter_map(|s| s.strip_prefix("Send_").map(str::to_owned)).collect(),
        agreements: vec![],
        assumptions: vec![],
        fairness: vec![],
        distinct: None,
        deferred_timers: false,
        coverage: None,
        automatic: None,
        lineage: None,
        windows: opts.windows.clone(),
        projection: Default::default(),
        trace: vec![],
        replay,
        failed: None,
        violation: None,
        violation_source: None,
        tlc: None,
        control_status: None,
        outcome_json: None,
        outcome_summary: None,
        evaluations: None,
    };
    let output = opts
        .out
        .as_ref()
        .map(|p| {
            fs::create_dir(p)
                .map_err(|e| format!("--out needs a new directory at {} ({e})", p.display()))
        })
        .transpose();
    if let Err(e) = output.as_ref() {
        report.issue("E0808", 0, e.clone());
    } else if let Err(e) = report.check(&opts, mode) {
        report.issue("E0808", 0, e);
    }
    if let (Ok(_), Some(dir)) = (output, opts.out.as_ref()) {
        if let Err(e) = fs::write(dir.join("report.json"), report.json() + "\n") {
            report.status = "unverified";
            report.issue("E0808", 0, format!("cannot save report ({e})"));
        }
    }
    if opts.json {
        println!("{}", report.json());
    } else {
        report.print();
    }
    if report.status == "bounded" || (opts.automatic && report.status == "analyzed")
        || (mode == Mode::Inventory && report.status == "inventory")
        || (mode == Mode::Candidate && report.status == "no-claims") {
        0
    } else {
        1
    }
}
