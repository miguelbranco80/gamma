// AST for the flat Bet 1 core language.
#![allow(dead_code)]

#[derive(Debug, Clone)]
pub struct SpecFile {
    pub file: String,
    pub base: usize,
    pub source: String,
}

impl SpecFile {
    pub fn local_error(&self, message: &str) -> String {
        if let Some((line, rest)) = message.strip_prefix("line ").and_then(|m| m.split_once(':')) {
            if let Ok(n) = line.parse::<usize>() {
                return format!("line {}:{rest}", n.saturating_sub(self.base));
            }
        }
        message.to_string()
    }

    pub fn end(&self) -> usize { self.base + self.source.lines().count() + 1 }
}

#[derive(Debug, Clone)]
pub struct ImportDecl {
    pub path: String,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct Program {
    /// Explicitly included owner declarations. Their virtual lines follow the module.
    pub spec: Option<SpecFile>,
    /// File identity for shared library declarations. Never emitted.
    pub source_path: Option<std::path::PathBuf>,
    pub module_name: String,
    pub version: u32,
    pub imports: Vec<ImportDecl>,
    /// Resolved & parsed modules referenced by `use "..."` (populated by the driver).
    pub imported_modules: Vec<Program>,
    pub types: Vec<TypeDecl>,
    pub functions: Vec<FnDecl>,
    pub externals: Vec<ExternalDecl>,
    pub events: Vec<VariantDecl>,
    pub state_versions: Vec<StateVersionDecl>,
    pub migrations: Vec<MigrateDecl>,
    pub views: Vec<ViewDecl>,
    /// Optional so pure verified library modules (e.g. `sealed type` + `fn`) need no `machine`.
    pub machine: Option<MachineDecl>,
    pub contract: Option<ContractDecl>,
    /// Mathematical claims about fresh commits. No effect on execution.
    pub checks: Vec<CommitCheck>,
}

#[derive(Debug, Clone)]
pub struct CommitCheck {
    pub name: String,
    pub line: usize,
    /// No event denotes a state invariant. An init check has no source.
    pub event: Option<String>,
    pub from: Option<String>,
    pub to: String,
    pub condition: Expr,
}

#[derive(Debug, Clone)]
pub struct FnDecl {
    pub name: String,
    pub params: Vec<FieldDecl>,
    pub ret_ty: TypeRef,
    pub iteration: Option<Iteration>,
    /// The result expression, after the loop if one is present.
    pub body: Expr,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct Iteration {
    pub requires: Vec<Expr>,
    pub ensures: Vec<Expr>,
    pub initial: Vec<FnLet>,
    pub condition: Expr,
    pub invariants: Vec<Expr>,
    pub decreases: Expr,
    pub steps: Vec<LocalStep>,
}

#[derive(Debug, Clone)]
pub enum LocalStep {
    Let(FnLet),
    Assign(FnLet),
    If { condition: Expr, yes: Vec<LocalStep>, no: Vec<LocalStep> },
}

#[derive(Debug, Clone, PartialEq)]
pub struct FnLet {
    pub name: String,
    pub value: Expr,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct ContractDecl {
    pub items: Vec<ContractItem>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub enum ContractItem {
    Enforce(BoundaryRule),
    FairCall { operation: String, line: usize },
    Invariant {
        name: String,
        formula: Formula,
        line: usize,
    },
    Witness {
        name: String,
        formula: Formula,
        line: usize,
    },
    Liveness {
        name: String,
        formula: Formula,
        line: usize,
    },
    Assumes {
        name: String,
        text: String,
        line: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct ViewPath {
    pub version: String,
    pub field: Option<String>,
}

impl ViewPath {
    pub fn label(&self) -> String {
        match &self.field {
            Some(f) => format!("{}.{f}", self.version),
            None => self.version.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ViewValue {
    Text(String),
    Flag(bool),
}

#[derive(Debug, Clone)]
pub enum Formula {
    ViewIs(ViewPath, ViewValue, usize),
    InState(String, usize),
    IsTerminal(usize),
    LinearLive(usize),
    Seen(String, usize),
    SeenFlag { event: String, field: String, value: bool, line: usize },
    SeenSince(String, String, usize),
    Holds(String, String, usize),
    Pending(String, String, usize),
    /// Total remote sends since initialization compared with a literal.
    Sent { external: String, operation: String, op: String, limit: u64, line: usize },
    Not(Box<Formula>, usize),
    And(Box<Formula>, Box<Formula>, usize),
    Or(Box<Formula>, Box<Formula>, usize),
    Implies(Box<Formula>, Box<Formula>, usize),
    LeadsTo(Box<Formula>, Box<Formula>, usize),
}

#[derive(Debug, Clone)]
pub enum TypeDecl {
    Record {
        name: String,
        is_linear: bool,
        is_sealed: bool,
        fields: Vec<FieldDecl>,
        line: usize,
    },
    Enum {
        name: String,
        is_linear: bool,
        is_sealed: bool,
        variants: Vec<VariantDecl>,
        line: usize,
    },
    Alias {
        name: String,
        base: TypeRef,
        refinement: Option<Expr>,
        line: usize,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub struct FieldDecl {
    pub name: String,
    pub ty: TypeRef,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TypeRef {
    pub name: String,
    pub args: Vec<TypeRef>,
    pub line: usize,
}

/// Three uniform variant payload shapes across `states`, `event`, enums, and `send` replies:
/// - `Unit`: `Cancelled`
/// - `Single(TypeRef)`: `Failed(String)`, `Paying(PaymentV2)`
/// - `Fields(Vec<FieldDecl>)`: `Draining { child: ChildHandle, target: DrainTarget }`
#[derive(Debug, Clone)]
pub enum VariantPayload {
    Unit,
    Single(TypeRef),
    Fields(Vec<FieldDecl>),
}

#[derive(Debug, Clone)]
pub struct VariantDecl {
    pub tag: String,
    pub payload: VariantPayload,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct ExternalDecl {
    pub name: String,
    pub ops: Vec<ExternalOp>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub enum ExternalOp {
    Emit {
        name: String,
        params: Vec<FieldDecl>,
        line: usize,
    },
    Send {
        local: bool,
        name: String,
        readonly: bool,
        params: Vec<FieldDecl>,
        replies: Vec<ReplyVariant>,
        line: usize,
    },
}

#[derive(Debug, Clone)]
pub struct ReplyVariant {
    pub tag: String,
    pub payload: VariantPayload,
    /// Declared `linear` type this reply closes (`Done(String) closes ChildHandle`).
    pub closes_type: Option<String>,
    /// (handle field, request argument) to compare with the settled command.
    pub closes_key: Option<(String, String)>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct StateVersionDecl {
    pub version: u32,
    pub states: Vec<StateVariantDecl>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct StateVariantDecl {
    pub tag: String,
    pub payload: VariantPayload,
    pub is_terminal: bool,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct MigrateDecl {
    pub from_ver: u32,
    pub to_ver: u32,
    pub arms: Vec<MigrateArm>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct MigrateArm {
    pub from_tag: String,
    pub binding: Option<String>,
    pub body: Expr,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct ViewDecl {
    pub name: String,
    pub result: TypeRef,
    pub arms: Vec<ViewArm>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct ViewArm {
    /// Several state tags can share one authored answer.
    pub grouped: bool,
    pub tag: String,
    pub binding: Option<String>,
    pub value: Expr,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct MachineDecl {
    pub is_task: bool,
    /// A public ticket supplies this immutable parameter from (scope, request ID).
    pub service_key: Option<String>,
    pub name: String,
    /// Immutable instance parameters (`machine TaskScheduler(task_id: String)`), persisted once.
    pub params: Vec<FieldDecl>,
    pub uses: Vec<String>,
    pub init: InitDecl,
    pub handlers: Vec<StateBlock>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct InitDecl {
    pub params: Vec<FieldDecl>,
    pub body: Block,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct StateBlock {
    pub state_tag: String,
    pub binding: Option<String>,
    pub timer: Option<TimerDecl>,
    pub defers: Vec<(String, usize)>,
    pub ignores: Vec<(String, usize)>,
    pub ons: Vec<OnHandler>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct TimerDecl {
    pub duration_ms: u64,
    pub event_name: String,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct OnHandler {
    pub patterns: Vec<EventPattern>,
    pub body: Block,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EventPattern {
    /// Either "Cancel", "RunTimeout", or "ChildRuntime.run_child::Done"
    pub event_key: String,
    pub binding: Option<String>,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct Block {
    pub stmts: Vec<Stmt>,
    pub tail: Transition,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub enum Stmt {
    Reply {
        external: String,
        op: String,
        subject: Expr,
        value: Expr,
        line: usize,
    },
    Let {
        annotation: Option<TypeRef>,
        name: String,
        value: Expr,
        line: usize,
    },
    Emit {
        external: String,
        op: String,
        args: Vec<(Option<String>, Expr)>,
        line: usize,
    },
    Send {
        bind: Option<String>,
        external: String,
        op: String,
        args: Vec<(Option<String>, Expr)>,
        line: usize,
    },
    Cancel {
        attempt_expr: Expr,
        line: usize,
    },
    Close {
        target: Expr,
        line: usize,
    },
    IfLet {
        tag: String,
        binding: Option<String>,
        scrutinee: Expr,
        then_stmts: Vec<Stmt>,
        else_stmts: Vec<Stmt>,
        line: usize,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub enum TransitionPayload {
    Unit,
    Expr(Box<Expr>),
    Fields(Vec<(String, Expr)>),
}

#[derive(Debug, Clone)]
pub enum Transition {
    Enter {
        state_tag: String,
        payload: TransitionPayload,
        line: usize,
    },
    Stay {
        state_tag: String,
        payload: TransitionPayload,
        line: usize,
    },
    If {
        cond: Expr,
        then_block: Box<Block>,
        else_block: Box<Block>,
        line: usize,
    },
    Match {
        scrutinee: Expr,
        arms: Vec<MatchArm>,
        line: usize,
    },
}

#[derive(Debug, Clone)]
pub struct MatchArm {
    pub tag: String,
    pub binding: Option<String>,
    pub block: Block,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ExprMatchArm {
    pub tag: String,
    pub binding: Option<String>,
    pub body: Expr,
    pub line: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Expr {
    Ident {
        name: String,
        line: usize,
    },
    Field {
        base: Box<Expr>,
        field: String,
        line: usize,
    },
    IntLit(i64, usize),
    BoolLit(bool, usize),
    StrLit(String, usize),
    RecordLit {
        type_name: String,
        fields: Vec<(String, Expr)>,
        line: usize,
    },
    RecordWith {
        base: Box<Expr>,
        updates: Vec<(String, Expr)>,
        line: usize,
    },
    Variant {
        tag: String,
        payload: TransitionPayload,
        line: usize,
    },
    Match {
        scrutinee: Box<Expr>,
        arms: Vec<ExprMatchArm>,
        line: usize,
    },
    If {
        cond: Box<Expr>,
        then_expr: Box<Expr>,
        else_expr: Box<Expr>,
        line: usize,
    },
    Block {
        lets: Vec<FnLet>,
        tail: Box<Expr>,
        line: usize,
    },
    UnaryOp {
        op: String,
        expr: Box<Expr>,
        line: usize,
    },
    BinOp {
        op: String,
        lhs: Box<Expr>,
        rhs: Box<Expr>,
        line: usize,
    },
    Call {
        module: Option<String>,
        callee: String,
        args: Vec<Expr>,
        line: usize,
    },
    SendExpr {
        external: String,
        op: String,
        args: Vec<(Option<String>, Expr)>,
        line: usize,
    },
}

impl Expr {
    pub fn line(&self) -> usize {
        match self {
            Expr::Ident { line, .. }
            | Expr::Field { line, .. }
            | Expr::IntLit(_, line)
            | Expr::BoolLit(_, line)
            | Expr::StrLit(_, line)
            | Expr::RecordLit { line, .. }
            | Expr::RecordWith { line, .. }
            | Expr::Variant { line, .. }
            | Expr::Match { line, .. }
            | Expr::If { line, .. }
            | Expr::Block { line, .. }
            | Expr::UnaryOp { line, .. }
            | Expr::BinOp { line, .. }
            | Expr::Call { line, .. }
            | Expr::SendExpr { line, .. } => *line,
        }
    }
}


impl ExternalDecl {
    pub fn is_local(&self) -> bool {
        self.ops.iter().any(|o| matches!(o, ExternalOp::Send { local: true, .. }))
    }

    /// One host method per declaration. The checker, outbox and control
    /// model instead walk every route in `ops`, including each named lane.
    pub fn methods(&self) -> impl Iterator<Item = (&str, &ExternalOp)> {
        let mut seen = std::collections::BTreeSet::new();
        self.ops.iter().filter_map(move |op| {
            let (ExternalOp::Emit { name, .. } | ExternalOp::Send { name, .. }) = op;
            let method = adapter_method(name);
            (!name.contains('.') || seen.insert(method)).then_some((method, op))
        })
    }
}

/// The parser adds exactly one dot to a method name for a named lane.
pub fn adapter_method(name: &str) -> &str {
    name.split_once('.').map_or(name, |(method, _)| method)
}

impl Program {
    /// Public request fields are JSON scalars, possibly under a refined alias.
    /// Both the checker and generated admission function use this whitelist.
    pub fn service_scalar(&self, ty: &TypeRef) -> Option<&'static str> {
        let mut seen = std::collections::BTreeSet::new();
        let mut cur = ty;
        while seen.insert(&cur.name) && cur.args.is_empty() {
            match cur.name.as_str() {
                "String" => return Some("string"),
                "Int" => return Some("integer"),
                "Nat" => return Some("natural"),
                "Bool" => return Some("boolean"),
                _ => {}
            }
            let mut types = self.types.iter().chain(self.imported_modules.iter().flat_map(|m| &m.types));
            cur = types.find_map(|d| match d {
                TypeDecl::Alias { name, base, .. } if *name == cur.name => Some(base),
                _ => None,
            })?;
        }
        None
    }
}

#[derive(Debug, Clone)]
pub struct BoundaryRule {
    pub name: String,
    pub ext: String,
    pub operation: String,
    pub reply: Option<String>,
    pub bindings: Vec<String>,
    pub source: Option<QueueSource>,
    pub predicate: Expr,
    pub line: usize,
}

#[derive(Debug, Clone)]
pub struct QueueSource {
    pub operation: String,
    pub head: String,
    pub tail: Option<String>,
}
