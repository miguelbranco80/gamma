use crate::ast::*;

#[path = "task.rs"]
mod task;
#[path = "iteration.rs"]
mod iteration;

#[derive(Debug, Clone, PartialEq)]
enum TokKind {
    Ident(String),
    Int(i64),
    Duration(u64),
    Str(String),
    LBrace,
    RBrace,
    LParen,
    RParen,
    LBracket,
    RBracket,
    Range,
    LAngle,
    RAngle,
    Colon,
    ColonColon,
    Comma,
    Dot,
    Pipe,
    Eq,
    EqEq,
    BangEq,
    Bang,
    AmpAmp,
    PipePipe,
    Implies,  // ==>
    LeadsTo,  // ~>
    Ge,
    Le,
    Plus,
    Minus,
    Star,
    Slash,
    Arrow,    // ->
    FatArrow, // =>
    Eof,
}

#[derive(Debug, Clone)]
struct Tok {
    kind: TokKind,
    line: usize,
}

fn lex(src: &str) -> Result<Vec<Tok>, String> {
    let bytes = src.as_bytes();
    let mut i = 0;
    let mut line = 1usize;
    let mut out = Vec::new();

    while i < bytes.len() {
        let c = bytes[i] as char;
        if c == ' ' || c == '\t' || c == '\r' {
            i += 1;
            continue;
        }
        if c == '\n' {
            line += 1;
            i += 1;
            continue;
        }
        if c == '/' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == '"' {
            i += 1;
            let start_line = line;
            let mut s = String::new();
            while i < bytes.len() && bytes[i] != b'"' {
                let ch = src[i..].chars().next().unwrap();
                i += ch.len_utf8();
                if ch == '\\' {
                    let Some(escaped) = src[i..].chars().next() else {
                        return Err(format!("line {line}: unterminated escape"));
                    };
                    i += escaped.len_utf8();
                    s.push(match escaped {
                        '"' | '\\' => escaped,
                        'n' => '\n',
                        'r' => '\r',
                        't' => '\t',
                        _ => return Err(format!("line {line}: unknown string escape \\{escaped}")),
                    });
                } else {
                    if ch == '\n' { line += 1; }
                    s.push(ch);
                }
            }
            if i >= bytes.len() {
                return Err(format!("line {start_line}: unterminated string literal"));
            }
            i += 1;
            out.push(Tok { kind: TokKind::Str(s), line: start_line });
            continue;
        }
        if c.is_ascii_digit() {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_digit() || bytes[i] == b'_') {
                i += 1;
            }
            let num_str: String = src[start..i].chars().filter(|ch| *ch != '_').collect();
            let val: i64 = num_str.parse().map_err(|e| format!("line {}: bad int: {}", line, e))?;
            const MAX_INTEGER: u64 = 9_007_199_254_740_991;
            if val as u64 > MAX_INTEGER {
                return Err(format!("line {line}: integer literal outside the safe integer range"));
            }
            // Optional duration suffix: ms, s, m, h, d
            let suf_start = i;
            while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
                i += 1;
            }
            let suf = &src[suf_start..i];
            if suf.is_empty() {
                out.push(Tok { kind: TokKind::Int(val), line });
            } else {
                let mult: u64 = match suf {
                    "ms" => 1,
                    "s" => 1_000,
                    "m" => 60_000,
                    "h" => 3_600_000,
                    "d" => 86_400_000,
                    _ => return Err(format!("line {}: unknown duration unit '{}'", line, suf)),
                };
                let ms = (val as u64).checked_mul(mult).filter(|&n| n <= MAX_INTEGER)
                    .ok_or_else(|| format!("line {line}: duration outside the safe millisecond range"))?;
                out.push(Tok { kind: TokKind::Duration(ms), line });
            }
            continue;
        }
        if c.is_ascii_alphabetic() || c == '_' {
            let start = i;
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_') {
                i += 1;
            }
            out.push(Tok { kind: TokKind::Ident(src[start..i].to_string()), line });
            continue;
        }

        if !bytes[i].is_ascii() {
            let ch = src[i..].chars().next().unwrap();
            return Err(format!("line {line}: unexpected character '{ch}' outside a string or comment"));
        }
        if bytes[i..].starts_with(b"..<") {
            out.push(Tok { kind: TokKind::Range, line });
            i += 3;
            continue;
        }
        if bytes[i..].starts_with(b"==>") {
            out.push(Tok { kind: TokKind::Implies, line });
            i += 3;
            continue;
        }

        let two = src.get(i..i + 2).unwrap_or("");
        match two {
            "::" => { out.push(Tok { kind: TokKind::ColonColon, line }); i += 2; continue; }
            "->" => { out.push(Tok { kind: TokKind::Arrow, line }); i += 2; continue; }
            "=>" => { out.push(Tok { kind: TokKind::FatArrow, line }); i += 2; continue; }
            "~>" => { out.push(Tok { kind: TokKind::LeadsTo, line }); i += 2; continue; }
            "&&" => { out.push(Tok { kind: TokKind::AmpAmp, line }); i += 2; continue; }
            "||" => { out.push(Tok { kind: TokKind::PipePipe, line }); i += 2; continue; }
            "==" => { out.push(Tok { kind: TokKind::EqEq, line }); i += 2; continue; }
            "!=" => { out.push(Tok { kind: TokKind::BangEq, line }); i += 2; continue; }
            ">=" => { out.push(Tok { kind: TokKind::Ge, line }); i += 2; continue; }
            "<=" => { out.push(Tok { kind: TokKind::Le, line }); i += 2; continue; }
            _ => {}
        }

        let kind = match c {
            '{' => TokKind::LBrace,
            '}' => TokKind::RBrace,
            '(' => TokKind::LParen,
            ')' => TokKind::RParen,
            '[' => TokKind::LBracket,
            ']' => TokKind::RBracket,
            '<' => TokKind::LAngle,
            '>' => TokKind::RAngle,
            ':' => TokKind::Colon,
            ',' => TokKind::Comma,
            '.' => TokKind::Dot,
            '|' => TokKind::Pipe,
            '=' => TokKind::Eq,
            '+' => TokKind::Plus,
            '-' => TokKind::Minus,
            '*' => TokKind::Star,
            '/' => TokKind::Slash,
            '!' => TokKind::Bang,
            _ => return Err(format!("line {}: unexpected character '{}'", line, c)),
        };
        out.push(Tok { kind, line });
        i += 1;
    }

    out.push(Tok { kind: TokKind::Eof, line });
    Ok(out)
}

pub struct Parser {
    toks: Vec<Tok>,
    pos: usize,
}

impl Parser {
    pub(crate) fn duration_literal(src: &str) -> Option<u64> {
        if !src.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return None;
        }
        match lex(src).ok()?.as_slice() {
            [Tok { kind: TokKind::Duration(ms), .. }, Tok { kind: TokKind::Eof, .. }] => Some(*ms),
            _ => None,
        }
    }

    pub fn parse_source(src: &str) -> Result<Program, String> {
        let toks = lex(src)?;
        let mut p = Parser { toks, pos: 0 };
        p.parse_program()
    }

    /// Only owner declarations can appear in a companion. Parse them with
    /// the same methods as inline blocks, then type check the union once.
    pub fn attach_spec(program: &mut Program, src: &str, base: usize) -> Result<(), String> {
        let mut toks = lex(src).map_err(|e| format!("lexer {e}"))?;
        for t in &mut toks { t.line += base; }
        let mut p = Parser { toks, pos: 0 };
        p.expect_kw("spec")?;
        let (name, line) = p.expect_ident()?;
        if name != program.module_name || program.machine.is_none() {
            return Err(format!("line {line}: expected spec for machine or task module {}", program.module_name));
        }
        p.expect(TokKind::LBrace)?;
        let mut contract = None;
        let mut checks = Vec::new();
        while p.peek().kind != TokKind::RBrace {
            if p.is_kw("checks") {
                checks.extend(p.parse_checks()?);
            } else if p.is_kw("contract") && contract.is_none() {
                contract = Some(p.parse_contract_decl()?);
            } else {
                return Err(format!("line {}: expected checks or a single contract in spec", p.peek().line));
            }
        }
        p.bump();
        if p.peek().kind != TokKind::Eof {
            return Err(format!("line {}: unexpected declaration after spec", p.peek().line));
        }
        if checks.is_empty() && contract.as_ref().is_none_or(|c| c.items.is_empty()) {
            return Err("empty spec".into());
        }
        if let Some(c) = contract {
            if let Some(existing) = &mut program.contract {
                existing.items.extend(c.items);
            } else {
                program.contract = Some(c);
            }
        }
        program.checks.extend(checks);
        Ok(())
    }

    pub fn parse_policy(src: &str) -> Result<ContractDecl, String> {
        let mut p = Parser { toks: lex(src)?, pos: 0 };
        let contract = p.parse_contract_decl()?;
        if p.peek().kind != TokKind::Eof {
            return Err(format!("line {}: expected a single contract block", p.peek().line));
        }
        Ok(contract)
    }

    fn peek(&self) -> &Tok {
        &self.toks[self.pos]
    }

    fn peek_n(&self, n: usize) -> &Tok {
        self.toks.get(self.pos + n).unwrap_or(self.toks.last().unwrap())
    }

    fn bump(&mut self) -> Tok {
        let t = self.toks[self.pos].clone();
        if self.pos + 1 < self.toks.len() {
            self.pos += 1;
        }
        t
    }

    fn is_kw(&self, kw: &str) -> bool {
        matches!(&self.peek().kind, TokKind::Ident(s) if s == kw)
    }

    fn is_kw_n(&self, n: usize, kw: &str) -> bool {
        matches!(&self.peek_n(n).kind, TokKind::Ident(s) if s == kw)
    }

    fn expect_kw(&mut self, kw: &str) -> Result<usize, String> {
        let t = self.bump();
        match t.kind {
            TokKind::Ident(s) if s == kw => Ok(t.line),
            other => Err(format!("line {}: expected '{}', found {:?}", t.line, kw, other)),
        }
    }

    fn expect_ident(&mut self) -> Result<(String, usize), String> {
        let t = self.bump();
        match t.kind {
            TokKind::Ident(s) => Ok((s, t.line)),
            other => Err(format!("line {}: expected identifier, found {:?}", t.line, other)),
        }
    }

    fn expect(&mut self, expected: TokKind) -> Result<usize, String> {
        let t = self.bump();
        if t.kind == expected {
            Ok(t.line)
        } else {
            Err(format!("line {}: expected {:?}, found {:?}", t.line, expected, t.kind))
        }
    }

    fn eat(&mut self, kind: TokKind) -> bool {
        if self.peek().kind == kind {
            self.bump();
            true
        } else {
            false
        }
    }

    fn parse_program(&mut self) -> Result<Program, String> {
        self.expect_kw("module")?;
        let (module_name, _) = self.expect_ident()?;
        self.expect_kw("version")?;
        let ver_tok = self.bump();
        let version = match ver_tok.kind {
            TokKind::Int(v) if v >= 1 => v as u32,
            other => return Err(format!("line {}: expected positive integer version, found {:?}", ver_tok.line, other)),
        };

        let mut spec = None;
        let mut imports = Vec::new();
        let mut types = Vec::new();
        let mut functions = Vec::new();
        let mut externals = Vec::new();
        let mut events = Vec::new();
        let mut state_versions = Vec::new();
        let mut migrations = Vec::new();
        let mut views = Vec::new();
        let mut machine = None;
        let mut task = None;
        let mut contract = None;
        let mut checks = Vec::new();

        while self.peek().kind != TokKind::Eof {
            if self.is_kw("spec") {
                let line = self.bump().line;
                if spec.is_some() {
                    return Err(format!("line {line}: duplicate spec inclusion"));
                }
                let TokKind::Str(file) = self.bump().kind else {
                    return Err(format!("line {line}: expected a quoted .spec.gamma path"));
                };
                if !file.ends_with(".spec.gamma") || std::path::Path::new(&file).is_absolute() {
                    return Err(format!("line {line}: expected a relative .spec.gamma path"));
                }
                spec = Some(SpecFile { file, base: 0, source: String::new() });
            } else if self.is_kw("use") {
                let uline = self.bump().line;
                let tok = self.bump();
                let path = match tok.kind {
                    TokKind::Str(s) => s,
                    other => return Err(format!("line {}: expected quoted module path after `use`, found {:?}", tok.line, other)),
                };
                imports.push(ImportDecl { path, line: uline });
            } else if self.is_kw("type") || self.is_kw("linear") || self.is_kw("sealed") {
                types.push(self.parse_type_decl()?);
            } else if self.is_kw("fn") {
                functions.push(self.parse_fn_decl()?);
            } else if self.is_kw("external") {
                externals.push(self.parse_external_decl()?);
            } else if self.is_kw("event") {
                events.extend(self.parse_event_block()?);
            } else if self.is_kw("states") {
                state_versions.push(self.parse_state_version_decl()?);
            } else if self.is_kw("state") {
                return Err(format!(
                    "line {}: use `states vN {{ ... }}` for top-level persisted state declarations (`state Name(x)` is for machine handler blocks)",
                    self.peek().line
                ));
            } else if self.is_kw("migrate") {
                migrations.push(self.parse_migrate_decl()?);
            } else if self.is_kw("view") {
                views.push(self.parse_view()?);
            } else if self.is_kw("task") {
                if task.is_some() || machine.is_some() {
                    return Err(format!("line {}: a module can define one task or machine", self.peek().line));
                }
                task = Some(self.parse_task()?);
            } else if self.is_kw("machine") {
                if machine.is_some() || task.is_some() {
                    return Err(format!("line {}: duplicate machine block", self.peek().line));
                }
                machine = Some(self.parse_machine_decl()?);
            } else if self.is_kw("checks") {
                checks.extend(self.parse_checks()?);
            } else if self.is_kw("contract") {
                if contract.is_some() {
                    return Err(format!("line {}: duplicate contract block", self.peek().line));
                }
                contract = Some(self.parse_contract_decl()?);
            } else {
                let t = self.peek();
                return Err(format!("line {}: unexpected top-level token {:?}", t.line, t.kind));
            }
        }

        if let Some(task) = task {
            if state_versions.iter().any(|sv| sv.version == version) {
                return Err(format!("line {}: the task defines states v{} through its named waits", task.line, version));
            }
            let (decl, schema) = task.lower(version, &externals, &events)?;
            task.check_lowering(version, &decl, &schema)?;
            machine = Some(decl);
            state_versions.push(schema);
        }
        Ok(Program {
            spec,
            source_path: None,
            module_name,
            version,
            imports,
            imported_modules: Vec::new(),
            types,
            functions,
            externals,
            events,
            state_versions,
            migrations,
            views,
            machine,
            contract,
            checks,
        })
    }

    fn parse_checks(&mut self) -> Result<Vec<CommitCheck>, String> {
        let line = self.expect_kw("checks")?;
        self.expect(TokKind::LBrace)?;
        let mut checks = Vec::new();
        while !self.eat(TokKind::RBrace) {
            if self.is_kw("invariant") {
                let line = self.bump().line;
                let name = self.expect_ident()?.0;
                self.expect_kw("in")?;
                let to = self.expect_ident()?.0;
                self.expect(TokKind::Colon)?;
                checks.push(CommitCheck { name, line, to, from: None, event: None,
                    condition: self.parse_expr()? });
                continue;
            }
            let group = self.expect_kw("on")?;
            let event = self.expect_ident()?.0;
            let from = if event == "init" { None } else {
                self.expect_kw("in")?;
                Some(self.expect_ident()?.0)
            };
            let to = if self.is_kw("to") || from.is_none() {
                self.expect_kw("to")?;
                self.expect_ident()?.0
            } else {
                from.clone().unwrap()
            };
            self.expect(TokKind::LBrace)?;
            let mut lets = Vec::new();
            while self.is_kw("let") {
                let line = self.bump().line;
                let name = self.expect_ident()?.0;
                self.expect(TokKind::Eq)?;
                lets.push(FnLet { name, value: self.parse_expr()?, line });
            }
            let count = checks.len();
            while !self.eat(TokKind::RBrace) {
                let line = self.expect_kw("ensures")?;
                let name = self.expect_ident()?.0;
                self.expect(TokKind::Colon)?;
                let condition = Expr::Block {
                    lets: lets.clone(), tail: Box::new(self.parse_expr()?), line
                };
                checks.push(CommitCheck { name, line, event: Some(event.clone()),
                    from: from.clone(), to: to.clone(), condition });
            }
            if checks.len() == count {
                return Err(format!("line {group}: expected an ensures clause"));
            }
        }
        if checks.is_empty() { return Err(format!("line {line}: empty checks block")); }
        Ok(checks)
    }

    fn parse_fn_decl(&mut self) -> Result<FnDecl, String> {
        let line = self.expect_kw("fn")?;
        let (name, _) = self.expect_ident()?;
        let params = self.parse_param_list()?;
        self.expect(TokKind::Arrow)?;
        let ret_ty = self.parse_type_ref()?;
        let (iteration, body) = if self.is_kw("requires") || self.is_kw("ensures") {
            let (iter, result) = self.parse_iteration()?;
            (Some(iter), result)
        } else {
            (None, self.parse_expr_block()?)
        };
        Ok(FnDecl { name, params, ret_ty, iteration, body, line })
    }

    fn parse_expr_block(&mut self) -> Result<Expr, String> {
        let line = self.expect(TokKind::LBrace)?;
        let mut lets = Vec::new();
        while self.is_kw("let") {
            let lline = self.bump().line;
            let (name, _) = self.expect_ident()?;
            self.expect(TokKind::Eq)?;
            let value = self.parse_expr()?;
            lets.push(FnLet { name, value, line: lline });
        }
        let tail = self.parse_expr()?;
        self.expect(TokKind::RBrace)?;
        if lets.is_empty() {
            Ok(tail)
        } else {
            Ok(Expr::Block { lets, tail: Box::new(tail), line })
        }
    }

    fn parse_type_ref(&mut self) -> Result<TypeRef, String> {
        let (name, line) = self.expect_ident()?;
        let mut args = Vec::new();
        if self.eat(TokKind::LAngle) {
            loop {
                args.push(self.parse_type_ref()?);
                if !self.eat(TokKind::Comma) {
                    break;
                }
            }
            self.expect(TokKind::RAngle)?;
        }
        Ok(TypeRef { name, args, line })
    }

    fn parse_field_decl(&mut self) -> Result<FieldDecl, String> {
        let (name, line) = self.expect_ident()?;
        self.expect(TokKind::Colon)?;
        let ty = self.parse_type_ref()?;
        Ok(FieldDecl { name, ty, line })
    }

    fn parse_variant_payload(&mut self) -> Result<VariantPayload, String> {
        if self.eat(TokKind::LParen) {
            let ty = self.parse_type_ref()?;
            self.expect(TokKind::RParen)?;
            Ok(VariantPayload::Single(ty))
        } else if self.eat(TokKind::LBrace) {
            let mut fields = Vec::new();
            while self.peek().kind != TokKind::RBrace {
                fields.push(self.parse_field_decl()?);
                self.eat(TokKind::Comma);
            }
            self.expect(TokKind::RBrace)?;
            Ok(VariantPayload::Fields(fields))
        } else {
            Ok(VariantPayload::Unit)
        }
    }

    fn parse_transition_payload(&mut self) -> Result<TransitionPayload, String> {
        if self.eat(TokKind::LParen) {
            let e = self.parse_expr()?;
            self.expect(TokKind::RParen)?;
            Ok(TransitionPayload::Expr(Box::new(e)))
        } else if self.peek().kind == TokKind::LBrace {
            let fields = self.parse_record_fields()?;
            Ok(TransitionPayload::Fields(fields))
        } else {
            Ok(TransitionPayload::Unit)
        }
    }

    fn parse_type_decl(&mut self) -> Result<TypeDecl, String> {
        let mut is_linear = false;
        let mut is_sealed = false;
        loop {
            if self.is_kw("linear") {
                self.bump();
                is_linear = true;
            } else if self.is_kw("sealed") {
                self.bump();
                is_sealed = true;
            } else {
                break;
            }
        }
        let line = self.expect_kw("type")?;
        let (name, nline) = self.expect_ident()?;
        if self.peek().kind == TokKind::LAngle {
            return Err(format!(
                "line {}: user-defined generic type '{}<...>' is not supported; only built-in Option<T>, Result<T, E>, List<T>, Map<K, V>, Set<T> take type arguments",
                nline, name
            ));
        }
        if self.eat(TokKind::LBrace) {
            let mut fields = Vec::new();
            while self.peek().kind != TokKind::RBrace {
                fields.push(self.parse_field_decl()?);
                self.eat(TokKind::Comma);
            }
            self.expect(TokKind::RBrace)?;
            Ok(TypeDecl::Record { name, is_linear, is_sealed, fields, line })
        } else if self.eat(TokKind::Eq) {
            // Distinguish type alias / refinement (`type Amount = Int where self > 0`, `type RequestId = String`)
            // from tagged enum (`type DrainTarget = ToCancelled | ToTimedOut`).
            if !self.eat(TokKind::Pipe) {
                let saved = self.pos;
                if let Ok(base) = self.parse_type_ref() {
                    if !matches!(self.peek().kind, TokKind::Pipe | TokKind::LParen | TokKind::LBrace) {
                        if is_linear || is_sealed {
                            return Err(format!(
                                "line {line}: alias `{name}` inherits its base type. Put `linear` or `sealed` on a record or enum declaration"
                            ));
                        }
                        let refinement = if self.is_kw("where") {
                            self.bump();
                            Some(self.parse_expr()?)
                        } else {
                            None
                        };
                        return Ok(TypeDecl::Alias { name, base, refinement, line });
                    }
                }
                self.pos = saved;
            }

            let mut variants = Vec::new();
            loop {
                let (tag, vline) = self.expect_ident()?;
                let payload = self.parse_variant_payload()?;
                variants.push(VariantDecl { tag, payload, line: vline });
                if !self.eat(TokKind::Pipe) {
                    break;
                }
            }
            Ok(TypeDecl::Enum { name, is_linear, is_sealed, variants, line })
        } else {
            Err(format!("line {}: expected '{{' or '=' after type '{}'", self.peek().line, name))
        }
    }

    fn parse_external_decl(&mut self) -> Result<ExternalDecl, String> {
        let line = self.expect_kw("external")?;
        let (name, _) = self.expect_ident()?;
        self.expect(TokKind::LBrace)?;
        let mut ops = Vec::new();
        let mut divided = std::collections::BTreeSet::new();
        while self.peek().kind != TokKind::RBrace {
            if self.is_kw("emit") {
                let oline = self.expect_kw("emit")?;
                let (op_name, _) = self.expect_ident()?;
                let params = self.parse_param_list()?;
                ops.push(ExternalOp::Emit { name: op_name, params, line: oline });
            } else if self.is_kw("send") || self.is_kw("call") {
                let local = self.is_kw("call");
                let oline = self.bump().line;
                let readonly = if self.is_kw("readonly") {
                    self.bump();
                    true
                } else {
                    false
                };
                let (op_name, _) = self.expect_ident()?;
                let params = self.parse_param_list()?;
                self.expect(TokKind::Arrow)?;
                self.eat(TokKind::Pipe);
                let mut replies = Vec::new();
                loop {
                    let (rtag, rline) = self.expect_ident()?;
                    let payload = self.parse_variant_payload()?;
                    let closes_type = if self.is_kw("closes") {
                        self.bump();
                        let (ty_name, _) = self.expect_ident()?;
                        Some(ty_name)
                    } else {
                        None
                    };
                    let closes_key = if closes_type.is_some() && self.eat(TokKind::LParen) {
                        let (field, _) = self.expect_ident()?;
                        let param = if self.eat(TokKind::Colon) {
                            self.expect_ident()?.0
                        } else {
                            field.clone()
                        };
                        self.expect(TokKind::RParen)?;
                        Some((field, param))
                    } else {
                        None
                    };
                    replies.push(ReplyVariant { tag: rtag, payload, closes_type, closes_key, line: rline });
                    if !self.eat(TokKind::Pipe) {
                        break;
                    }
                }
                if self.is_kw("lanes") {
                    self.bump();
                    if local {
                        return Err(format!("line {oline}: only remote sends can declare lanes"));
                    }
                    if !divided.insert(op_name.clone()) {
                        return Err(format!("line {oline}: declare all lanes for {name}.{op_name} together"));
                    }
                    self.expect(TokKind::LParen)?;
                    loop {
                        let (lane, _) = self.expect_ident()?;
                        // Expansion happens once, before checking or lowering.
                        // A lane is a route, never an argument or a new method.
                        ops.push(ExternalOp::Send {
                            local, name: format!("{op_name}.{lane}"), readonly,
                            params: params.clone(), replies: replies.clone(), line: oline,
                        });
                        if !self.eat(TokKind::Comma) { break; }
                    }
                    self.expect(TokKind::RParen)?;
                } else {
                    ops.push(ExternalOp::Send { local, name: op_name, readonly, params, replies, line: oline });
                }
            } else {
                return Err(format!("line {}: expected 'emit', 'send' or 'call' inside external '{}'", self.peek().line, name));
            }
        }
        self.expect(TokKind::RBrace)?;
        for op in &ops {
            let (ExternalOp::Send { name: method, line, .. } | ExternalOp::Emit { name: method, line, .. }) = op;
            if divided.contains(method) {
                return Err(format!("line {line}: {name}.{method} already declares lanes and cannot also be an ordinary method"));
            }
        }
        Ok(ExternalDecl { name, ops, line })
    }

    fn parse_param_list(&mut self) -> Result<Vec<FieldDecl>, String> {
        self.expect(TokKind::LParen)?;
        let mut params = Vec::new();
        while self.peek().kind != TokKind::RParen {
            params.push(self.parse_field_decl()?);
            if !self.eat(TokKind::Comma) {
                break;
            }
        }
        self.expect(TokKind::RParen)?;
        Ok(params)
    }

    fn parse_event_block(&mut self) -> Result<Vec<VariantDecl>, String> {
        self.expect_kw("event")?;
        self.expect(TokKind::LBrace)?;
        let mut out = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            let (tag, line) = self.expect_ident()?;
            let payload = self.parse_variant_payload()?;
            out.push(VariantDecl { tag, payload, line });
            self.eat(TokKind::Comma);
        }
        self.expect(TokKind::RBrace)?;
        Ok(out)
    }

    fn parse_state_version_decl(&mut self) -> Result<StateVersionDecl, String> {
        let line = self.expect_kw("states")?;
        let (vname, vline) = self.expect_ident()?;
        let version: u32 = vname
            .strip_prefix('v')
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("line {}: expected state version like 'v1', found '{}'", vline, vname))?;
        self.expect(TokKind::LBrace)?;
        let mut states = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            let is_terminal = if self.is_kw("terminal") {
                self.bump();
                true
            } else {
                false
            };
            let (tag, sline) = self.expect_ident()?;
            let payload = self.parse_variant_payload()?;
            states.push(StateVariantDecl { tag, payload, is_terminal, line: sline });
            self.eat(TokKind::Comma);
        }
        self.expect(TokKind::RBrace)?;
        Ok(StateVersionDecl { version, states, line })
    }

    fn parse_view(&mut self) -> Result<ViewDecl, String> {
        let line = self.expect_kw("view")?;
        let (name, _) = self.expect_ident()?;
        self.expect(TokKind::Arrow)?;
        let result = self.parse_type_ref()?;
        self.expect(TokKind::LBrace)?;
        let mut arms = Vec::new();
        while !self.eat(TokKind::RBrace) {
            let mut tags = vec![self.expect_ident()?];
            while self.eat(TokKind::Pipe) {
                tags.push(self.expect_ident()?);
            }
            let binding = if self.eat(TokKind::LParen) {
                if tags.len() != 1 {
                    return Err(format!("line {}: bind a single view state at a time", self.peek().line));
                }
                let b = self.expect_ident()?.0;
                self.expect(TokKind::RParen)?;
                Some(b)
            } else { None };
            self.expect(TokKind::FatArrow)?;
            let value = self.parse_expr()?;
            let grouped = tags.len() > 1;
            for (tag, line) in tags {
                arms.push(ViewArm { grouped, tag, binding: binding.clone(), value: value.clone(), line });
            }
            self.eat(TokKind::Comma);
        }
        Ok(ViewDecl { name, result, arms, line })
    }

    fn parse_migrate_decl(&mut self) -> Result<MigrateDecl, String> {
        let line = self.expect_kw("migrate")?;
        let (from_s, fline) = self.expect_ident()?;
        let from_ver: u32 = from_s
            .strip_prefix('v')
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("line {}: expected 'vN', found '{}'", fline, from_s))?;
        self.expect(TokKind::Arrow)?;
        let (to_s, tline) = self.expect_ident()?;
        let to_ver: u32 = to_s
            .strip_prefix('v')
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| format!("line {}: expected 'vN', found '{}'", tline, to_s))?;
        self.expect(TokKind::LBrace)?;
        let mut arms = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            let (from_tag, aline) = self.expect_ident()?;
            let binding = if self.eat(TokKind::LParen) {
                let (b, _) = self.expect_ident()?;
                self.expect(TokKind::RParen)?;
                Some(b)
            } else {
                None
            };
            self.expect(TokKind::FatArrow)?;
            let (target_tag, tline) = self.expect_ident()?;
            let payload = self.parse_transition_payload()?;
            let body = Expr::Variant { tag: target_tag, payload, line: tline };
            arms.push(MigrateArm { from_tag, binding, body, line: aline });
            self.eat(TokKind::Comma);
        }
        self.expect(TokKind::RBrace)?;
        Ok(MigrateDecl { from_ver, to_ver, arms, line })
    }

    fn parse_contract_decl(&mut self) -> Result<ContractDecl, String> {
        let line = self.expect_kw("contract")?;
        self.expect(TokKind::LBrace)?;
        let mut items = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            if self.is_kw("invariant") {
                let iline = self.bump().line;
                let (name, _) = self.expect_ident()?;
                self.expect(TokKind::Colon)?;
                self.expect_kw("always")?;
                let formula = self.parse_formula()?;
                items.push(ContractItem::Invariant { name, formula, line: iline });
            } else if self.is_kw("liveness") {
                let lline = self.bump().line;
                let (name, _) = self.expect_ident()?;
                self.expect(TokKind::Colon)?;
                self.expect_kw("always")?;
                let formula = self.parse_formula()?;
                items.push(ContractItem::Liveness { name, formula, line: lline });
            } else if self.is_kw("witness") {
                let line = self.bump().line;
                let (name, _) = self.expect_ident()?;
                self.expect(TokKind::Colon)?;
                let formula = self.parse_formula()?;
                items.push(ContractItem::Witness { name, formula, line });
            } else if self.is_kw("fair") {
                let line = self.bump().line;
                let (ext, _) = self.expect_ident()?;
                self.expect(TokKind::Dot)?;
                let op = self.parse_operation()?;
                let mut operation = format!("{ext}.{op}");
                if self.eat(TokKind::ColonColon) {
                    let (tag, _) = self.expect_ident()?;
                    operation.push_str(&format!("::{tag}"));
                }
                items.push(ContractItem::FairCall { operation, line });
            } else if self.is_kw("enforce") {
                let line = self.bump().line;
                let (name, _) = self.expect_ident()?;
                self.expect_kw("on")?;
                let (ext, _) = self.expect_ident()?;
                self.expect(TokKind::Dot)?;
                let operation = self.parse_operation()?;
                let reply = if self.eat(TokKind::ColonColon) { Some(self.expect_ident()?.0) } else { None };
                self.expect(TokKind::LParen)?;
                let mut bindings = Vec::new();
                while self.peek().kind != TokKind::RParen {
                    bindings.push(self.expect_ident()?.0);
                    if !self.eat(TokKind::Comma) { break; }
                }
                self.expect(TokKind::RParen)?;
                let source = if self.is_kw("from") {
                    self.bump();
                    let (ext, _) = self.expect_ident()?;
                    self.expect(TokKind::Dot)?;
                    let (op, _) = self.expect_ident()?;
                    self.expect(TokKind::LParen)?;
                    let head = self.expect_ident()?.0;
                    let tail = if self.eat(TokKind::Comma) { Some(self.expect_ident()?.0) } else { None };
                    self.expect(TokKind::RParen)?;
                    Some(QueueSource { operation: format!("{ext}.{op}"), head, tail })
                } else { None };
                self.expect(TokKind::FatArrow)?;
                let predicate = self.parse_expr()?;
                items.push(ContractItem::Enforce(BoundaryRule {
                    name, ext, operation, reply, bindings, source, predicate, line,
                }));
            } else if self.is_kw("assumes") {
                let aline = self.bump().line;
                let (name, _) = self.expect_ident()?;
                self.expect(TokKind::Colon)?;
                let tok = self.bump();
                let text = match tok.kind {
                    TokKind::Str(s) => s,
                    other => return Err(format!("line {}: expected assumption string literal, found {:?}", tok.line, other)),
                };
                items.push(ContractItem::Assumes { name, text, line: aline });
            } else {
                return Err(format!("line {}: expected 'invariant', 'liveness', 'witness', 'enforce', 'fair', or 'assumes' inside contract", self.peek().line));
            }
        }
        self.expect(TokKind::RBrace)?;
        Ok(ContractDecl { items, line })
    }

    fn parse_formula(&mut self) -> Result<Formula, String> {
        let lhs = self.parse_formula_implies()?;
        if self.peek().kind == TokKind::LeadsTo {
            let line = self.bump().line;
            let rhs = self.parse_formula()?;
            Ok(Formula::LeadsTo(Box::new(lhs), Box::new(rhs), line))
        } else {
            Ok(lhs)
        }
    }

    fn parse_formula_implies(&mut self) -> Result<Formula, String> {
        let lhs = self.parse_formula_or()?;
        if self.peek().kind == TokKind::Implies {
            let line = self.bump().line;
            let rhs = self.parse_formula_implies()?;
            Ok(Formula::Implies(Box::new(lhs), Box::new(rhs), line))
        } else {
            Ok(lhs)
        }
    }

    fn parse_formula_or(&mut self) -> Result<Formula, String> {
        let mut lhs = self.parse_formula_and()?;
        while self.peek().kind == TokKind::PipePipe {
            let line = self.bump().line;
            let rhs = self.parse_formula_and()?;
            lhs = Formula::Or(Box::new(lhs), Box::new(rhs), line);
        }
        Ok(lhs)
    }

    fn parse_formula_and(&mut self) -> Result<Formula, String> {
        let mut lhs = self.parse_formula_unary()?;
        while self.peek().kind == TokKind::AmpAmp {
            let line = self.bump().line;
            let rhs = self.parse_formula_unary()?;
            lhs = Formula::And(Box::new(lhs), Box::new(rhs), line);
        }
        Ok(lhs)
    }

    fn parse_formula_unary(&mut self) -> Result<Formula, String> {
        if self.peek().kind == TokKind::Bang {
            let line = self.bump().line;
            let inner = self.parse_formula_unary()?;
            Ok(Formula::Not(Box::new(inner), line))
        } else {
            self.parse_formula_primary()
        }
    }

    fn parse_formula_primary(&mut self) -> Result<Formula, String> {
        let t = self.peek().clone();
        match t.kind {
            TokKind::LParen => {
                self.bump();
                let f = self.parse_formula()?;
                self.expect(TokKind::RParen)?;
                Ok(f)
            }
            TokKind::Ident(ref s) if s == "in" => {
                let line = self.bump().line;
                let (st, _) = self.expect_ident()?;
                Ok(Formula::InState(st, line))
            }
            TokKind::Ident(ref s) if s == "view" => {
                let line = self.bump().line;
                self.expect(TokKind::LParen)?;
                let (version, _) = self.expect_ident()?;
                let field = if self.eat(TokKind::Dot) { Some(self.expect_ident()?.0) } else { None };
                self.expect(TokKind::RParen)?;
                let negate = match self.bump().kind {
                    TokKind::EqEq => false,
                    TokKind::BangEq => true,
                    _ => return Err(format!("line {line}: compare view(...) with == or !=")),
                };
                let val = match self.bump().kind {
                    TokKind::Str(text) => ViewValue::Text(text),
                    TokKind::Ident(b) if b == "true" || b == "false" => ViewValue::Flag(b == "true"),
                    _ => return Err(format!("line {line}: expected a string or boolean literal after view comparison")),
                };
                let test = Formula::ViewIs(ViewPath { version, field }, val, line);
                Ok(if negate { Formula::Not(Box::new(test), line) } else { test })
            }
            TokKind::Ident(ref s) if s == "is_terminal" => {
                let line = self.bump().line;
                Ok(Formula::IsTerminal(line))
            }
            TokKind::Ident(ref s) if s == "linear_live" => {
                let line = self.bump().line;
                Ok(Formula::LinearLive(line))
            }
            TokKind::Ident(ref s) if s == "holds" || s == "pending" => {
                let line = self.bump().line;
                self.expect(TokKind::LParen)?;
                let (owner, _) = self.expect_ident()?;
                self.expect(TokKind::Dot)?;
                let member = if s == "pending" { self.parse_operation()? } else { self.expect_ident()?.0 };
                self.expect(TokKind::RParen)?;
                Ok(if s == "holds" {
                    Formula::Holds(owner, member, line)
                } else {
                    Formula::Pending(owner, member, line)
                })
            }
            TokKind::Ident(ref s) if s == "sent" => {
                let line = self.bump().line;
                self.expect(TokKind::LParen)?;
                let (external, _) = self.expect_ident()?;
                self.expect(TokKind::Dot)?;
                let operation = self.parse_operation()?;
                self.expect(TokKind::RParen)?;
                let op = self.comparison()
                    .ok_or_else(|| format!("line {line}: compare sent(...) with a nonnegative integer"))?;
                self.bump();
                let limit = match self.bump().kind {
                    TokKind::Int(n) if n >= 0 => n as u64,
                    _ => return Err(format!("line {line}: sent(...) requires a nonnegative integer literal")),
                };
                Ok(Formula::Sent { external, operation, op: op.into(), limit, line })
            }
            TokKind::Ident(ref s) if s == "seen" || s == "seen_since" => {
                let line = self.bump().line;
                self.expect(TokKind::LParen)?;
                let (ev, _) = self.parse_event_key()?;
                let fact = if s == "seen" && self.is_kw("where") {
                    self.bump();
                    let (field, _) = self.expect_ident()?;
                    self.expect(TokKind::EqEq)?;
                    let value = match self.bump().kind {
                        TokKind::Ident(b) if b == "true" || b == "false" => b == "true",
                        _ => return Err(format!("line {line}: a seen reply filter needs true or false")),
                    };
                    Formula::SeenFlag { event: ev, field, value, line }
                } else if s == "seen_since" {
                    self.expect(TokKind::Comma)?;
                    let (reset, _) = self.parse_event_key()?;
                    Formula::SeenSince(ev, reset, line)
                } else {
                    Formula::Seen(ev, line)
                };
                self.expect(TokKind::RParen)?;
                Ok(fact)
            }
            _ => Err(format!("line {}: unexpected token in contract formula: {:?}", t.line, t.kind)),
        }
    }

    fn parse_machine_decl(&mut self) -> Result<MachineDecl, String> {
        let line = self.expect_kw("machine")?;
        let (name, _) = self.expect_ident()?;
        let params = if self.peek().kind == TokKind::LParen {
            self.parse_param_list()?
        } else {
            Vec::new()
        };
        let mut uses = Vec::new();
        if self.is_kw("uses") {
            self.bump();
            loop {
                let (u, _) = self.expect_ident()?;
                uses.push(u);
                if !self.eat(TokKind::Comma) {
                    break;
                }
            }
        }
        self.expect(TokKind::LBrace)?;
        let init = self.parse_init_decl()?;
        let mut handlers = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            handlers.push(self.parse_state_block()?);
        }
        self.expect(TokKind::RBrace)?;
        Ok(MachineDecl { is_task: false, service_key: None, name, params, uses, init, handlers, line })
    }

    fn parse_init_decl(&mut self) -> Result<InitDecl, String> {
        let line = self.expect_kw("init")?;
        let params = self.parse_param_list()?;
        self.expect(TokKind::FatArrow)?;
        let body = self.parse_block_or_transition()?;
        Ok(InitDecl { params, body, line })
    }

    fn parse_state_block(&mut self) -> Result<StateBlock, String> {
        let line = self.expect_kw("state")?;
        let (state_tag, _) = self.expect_ident()?;
        let binding = if self.eat(TokKind::LParen) {
            let (b, _) = self.expect_ident()?;
            self.expect(TokKind::RParen)?;
            Some(b)
        } else {
            None
        };
        let timer = if self.is_kw("after") {
            let tline = self.bump().line;
            let dtok = self.bump();
            let duration_ms = match dtok.kind {
                TokKind::Duration(ms) => ms,
                other => return Err(format!("line {}: expected duration after 'after', found {:?}", dtok.line, other)),
            };
            self.expect(TokKind::FatArrow)?;
            let (event_name, _) = self.expect_ident()?;
            Some(TimerDecl { duration_ms, event_name, line: tline })
        } else {
            None
        };
        self.expect(TokKind::LBrace)?;
        let mut defers = Vec::new();
        let mut ignores = Vec::new();
        let mut ons = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            if self.is_kw("defer") {
                self.bump();
                loop {
                    let (ev, eline) = self.expect_ident()?;
                    defers.push((ev, eline));
                    if !self.eat(TokKind::Comma) {
                        break;
                    }
                }
            } else if self.is_kw("ignore") {
                self.bump();
                loop {
                    let (ev, eline) = self.parse_event_key()?;
                    ignores.push((ev, eline));
                    if !self.eat(TokKind::Comma) {
                        break;
                    }
                }
            } else if self.is_kw("on") {
                let oline = self.bump().line;
                let mut patterns = Vec::new();
                loop {
                    patterns.extend(self.parse_event_patterns()?);
                    if !self.eat(TokKind::Pipe) {
                        break;
                    }
                }
                self.expect(TokKind::FatArrow)?;
                let body = self.parse_block_or_transition()?;
                ons.push(OnHandler { patterns, body, line: oline });
            } else {
                return Err(format!("line {}: expected 'on', 'defer', or 'ignore' in state '{}'", self.peek().line, state_tag));
            }
        }
        self.expect(TokKind::RBrace)?;
        Ok(StateBlock { state_tag, binding, timer, defers, ignores, ons, line })
    }

    fn parse_event_patterns(&mut self) -> Result<Vec<EventPattern>, String> {
        let (first, line) = self.expect_ident()?;
        if self.eat(TokKind::Dot) {
            let op = self.parse_operation()?;
            self.expect(TokKind::ColonColon)?;
            if self.eat(TokKind::LBrace) {
                let mut pats = Vec::new();
                loop {
                    let (reply, rline) = self.expect_ident()?;
                    let binding = if self.eat(TokKind::LParen) {
                        let (b, _) = self.expect_ident()?;
                        self.expect(TokKind::RParen)?;
                        Some(b)
                    } else {
                        None
                    };
                    pats.push(EventPattern {
                        event_key: format!("{}.{}::{}", first, op, reply),
                        binding,
                        line: rline,
                    });
                    if !self.eat(TokKind::Pipe) && !self.eat(TokKind::Comma) {
                        break;
                    }
                }
                self.expect(TokKind::RBrace)?;
                Ok(pats)
            } else {
                let (reply, _) = self.expect_ident()?;
                let binding = if self.eat(TokKind::LParen) {
                    let (b, _) = self.expect_ident()?;
                    self.expect(TokKind::RParen)?;
                    Some(b)
                } else {
                    None
                };
                Ok(vec![EventPattern {
                    event_key: format!("{}.{}::{}", first, op, reply),
                    binding,
                    line,
                }])
            }
        } else {
            let binding = if self.eat(TokKind::LParen) {
                let (b, _) = self.expect_ident()?;
                self.expect(TokKind::RParen)?;
                Some(b)
            } else {
                None
            };
            Ok(vec![EventPattern { event_key: first, binding, line }])
        }
    }

    fn parse_event_key(&mut self) -> Result<(String, usize), String> {
        let (first, line) = self.expect_ident()?;
        if self.eat(TokKind::Dot) {
            let op = self.parse_operation()?;
            self.expect(TokKind::ColonColon)?;
            let (reply, _) = self.expect_ident()?;
            Ok((format!("{}.{}::{}", first, op, reply), line))
        } else {
            Ok((first, line))
        }
    }

    fn parse_block_or_transition(&mut self) -> Result<Block, String> {
        if self.peek().kind == TokKind::LBrace {
            self.parse_block()
        } else {
            let line = self.peek().line;
            let tail = self.parse_transition()?;
            Ok(Block { stmts: Vec::new(), tail, line })
        }
    }

    fn parse_block(&mut self) -> Result<Block, String> {
        let line = self.expect(TokKind::LBrace)?;
        let mut stmts = Vec::new();
        loop {
            if self.is_kw("if") && self.is_kw_n(1, "let") {
                stmts.push(self.parse_if_let_stmt()?);
            } else if self.is_kw("enter") || self.is_kw("stay") || self.is_kw("if") || self.is_kw("match") {
                let tail = self.parse_transition()?;
                self.expect(TokKind::RBrace)?;
                return Ok(Block { stmts, tail, line });
            } else {
                stmts.push(self.parse_stmt()?);
            }
        }
    }

    fn parse_stmt(&mut self) -> Result<Stmt, String> {
        if self.is_kw("if") && self.is_kw_n(1, "let") {
            self.parse_if_let_stmt()
        } else if self.is_kw("let") {
            let sline = self.bump().line;
            let (name, _) = self.expect_ident()?;
            self.expect(TokKind::Eq)?;
            if self.is_kw("send") {
                self.bump();
                let (ext, op, args) = self.parse_qualified_call()?;
                Ok(Stmt::Send { bind: Some(name), external: ext, op, args, line: sline })
            } else {
                let value = self.parse_expr()?;
                Ok(Stmt::Let { name, annotation: None, value, line: sline })
            }
        } else if self.is_kw("reply") {
            let line = self.bump().line;
            let (external, op, args) = self.parse_qualified_call()?;
            let [(None, subject), (None, value)] = args.as_slice() else {
                return Err(format!("line {line}: expected reply Interface.operation(original, answer)"));
            };
            Ok(Stmt::Reply { external, op, subject: subject.clone(), value: value.clone(), line })
        } else if self.is_kw("emit") {
            let sline = self.bump().line;
            let (ext, op, args) = self.parse_qualified_call()?;
            Ok(Stmt::Emit { external: ext, op, args, line: sline })
        } else if self.is_kw("send") {
            let sline = self.bump().line;
            let (ext, op, args) = self.parse_qualified_call()?;
            Ok(Stmt::Send { bind: None, external: ext, op, args, line: sline })
        } else if self.is_kw("cancel") {
            let sline = self.bump().line;
            let attempt_expr = self.parse_expr()?;
            Ok(Stmt::Cancel { attempt_expr, line: sline })
        } else if self.is_kw("close") {
            let sline = self.bump().line;
            let target = self.parse_expr()?;
            Ok(Stmt::Close { target, line: sline })
        } else {
            Err(format!("line {}: expected statement or transition ('enter'/'stay'/'if'/'match'), found {:?}", self.peek().line, self.peek().kind))
        }
    }

    fn parse_if_let_stmt(&mut self) -> Result<Stmt, String> {
        let line = self.expect_kw("if")?;
        self.expect_kw("let")?;
        let (tag, _) = self.expect_ident()?;
        let binding = if self.eat(TokKind::LParen) {
            let (b, _) = self.expect_ident()?;
            self.expect(TokKind::RParen)?;
            Some(b)
        } else {
            None
        };
        self.expect(TokKind::Eq)?;
        let scrutinee = self.parse_expr()?;
        let then_stmts = self.parse_stmt_block()?;
        let else_stmts = if self.is_kw("else") {
            self.bump();
            self.parse_stmt_block()?
        } else {
            Vec::new()
        };
        Ok(Stmt::IfLet { tag, binding, scrutinee, then_stmts, else_stmts, line })
    }

    fn parse_stmt_block(&mut self) -> Result<Vec<Stmt>, String> {
        self.expect(TokKind::LBrace)?;
        let mut stmts = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            if self.is_kw("enter") || self.is_kw("stay") {
                return Err(format!(
                    "line {}: '{}' is not allowed inside non-terminating `if let`; use exhaustive `match` for transitions",
                    self.peek().line,
                    if self.is_kw("enter") { "enter" } else { "stay" }
                ));
            }
            stmts.push(self.parse_stmt()?);
        }
        self.expect(TokKind::RBrace)?;
        Ok(stmts)
    }

    fn parse_operation(&mut self) -> Result<String, String> {
        let (mut op, _) = self.expect_ident()?;
        if self.eat(TokKind::Dot) {
            op.push('.');
            op.push_str(&self.expect_ident()?.0);
        }
        Ok(op)
    }

    fn parse_qualified_call(&mut self) -> Result<(String, String, Vec<(Option<String>, Expr)>), String> {
        let (ext, _) = self.expect_ident()?;
        self.expect(TokKind::Dot)?;
        let op = self.parse_operation()?;
        let args = self.parse_arg_list()?;
        Ok((ext, op, args))
    }

    fn parse_arg_list(&mut self) -> Result<Vec<(Option<String>, Expr)>, String> {
        self.expect(TokKind::LParen)?;
        let mut args = Vec::new();
        while self.peek().kind != TokKind::RParen {
            let is_named = matches!(self.peek().kind, TokKind::Ident(_)) && self.peek_n(1).kind == TokKind::Colon;
            if is_named {
                let (label, _) = self.expect_ident()?;
                self.expect(TokKind::Colon)?;
                let val = self.parse_expr()?;
                args.push((Some(label), val));
            } else {
                let val = self.parse_expr()?;
                args.push((None, val));
            }
            if !self.eat(TokKind::Comma) {
                break;
            }
        }
        self.expect(TokKind::RParen)?;
        Ok(args)
    }

    fn parse_transition(&mut self) -> Result<Transition, String> {
        if self.is_kw("enter") {
            let line = self.bump().line;
            let (state_tag, _) = self.expect_ident()?;
            let payload = self.parse_transition_payload()?;
            Ok(Transition::Enter { state_tag, payload, line })
        } else if self.is_kw("stay") {
            let line = self.bump().line;
            let (state_tag, _) = self.expect_ident()?;
            let payload = self.parse_transition_payload()?;
            Ok(Transition::Stay { state_tag, payload, line })
        } else if self.is_kw("if") {
            let line = self.bump().line;
            let cond = self.parse_expr()?;
            let then_block = Box::new(self.parse_block()?);
            self.expect_kw("else")?;
            let else_block = if self.is_kw("if") {
                let eline = self.peek().line;
                let nested = self.parse_transition()?;
                Box::new(Block { stmts: Vec::new(), tail: nested, line: eline })
            } else {
                Box::new(self.parse_block()?)
            };
            Ok(Transition::If { cond, then_block, else_block, line })
        } else if self.is_kw("match") {
            let line = self.bump().line;
            let scrutinee = self.parse_expr()?;
            self.expect(TokKind::LBrace)?;
            let mut arms = Vec::new();
            while self.peek().kind != TokKind::RBrace {
                let (tag, aline) = self.expect_ident()?;
                let binding = if self.eat(TokKind::LParen) {
                    let (b, _) = self.expect_ident()?;
                    self.expect(TokKind::RParen)?;
                    Some(b)
                } else {
                    None
                };
                self.expect(TokKind::FatArrow)?;
                let block = self.parse_block_or_transition()?;
                arms.push(MatchArm { tag, binding, block, line: aline });
                self.eat(TokKind::Comma);
            }
            self.expect(TokKind::RBrace)?;
            Ok(Transition::Match { scrutinee, arms, line })
        } else {
            Err(format!("line {}: expected transition ('enter', 'stay', 'if', 'match'), found {:?}", self.peek().line, self.peek().kind))
        }
    }

    fn parse_expr(&mut self) -> Result<Expr, String> {
        self.parse_or()
    }

    fn parse_or(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_and()?;
        while self.peek().kind == TokKind::PipePipe {
            let line = self.bump().line;
            let rhs = self.parse_and()?;
            lhs = Expr::BinOp { op: "||".to_string(), lhs: Box::new(lhs), rhs: Box::new(rhs), line };
        }
        Ok(lhs)
    }

    fn parse_and(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_cmp()?;
        while self.peek().kind == TokKind::AmpAmp {
            let line = self.bump().line;
            let rhs = self.parse_cmp()?;
            lhs = Expr::BinOp { op: "&&".to_string(), lhs: Box::new(lhs), rhs: Box::new(rhs), line };
        }
        Ok(lhs)
    }

    fn comparison(&self) -> Option<&'static str> {
        match self.peek().kind {
            TokKind::EqEq => Some("=="),
            TokKind::BangEq => Some("!="),
            TokKind::Ge => Some(">="),
            TokKind::Le => Some("<="),
            TokKind::LAngle => Some("<"),
            TokKind::RAngle => Some(">"),
            _ => None,
        }
    }

    fn parse_cmp(&mut self) -> Result<Expr, String> {
        let lhs = self.parse_add()?;
        if let Some(op_str) = self.comparison() {
            let line = self.bump().line;
            let rhs = self.parse_add()?;
            Ok(Expr::BinOp { op: op_str.to_string(), lhs: Box::new(lhs), rhs: Box::new(rhs), line })
        } else {
            Ok(lhs)
        }
    }

    fn parse_add(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_mul()?;
        loop {
            let op = match self.peek().kind {
                TokKind::Plus => Some("+"),
                TokKind::Minus => Some("-"),
                _ => None,
            };
            if let Some(op_str) = op {
                let line = self.bump().line;
                let rhs = self.parse_mul()?;
                lhs = Expr::BinOp { op: op_str.to_string(), lhs: Box::new(lhs), rhs: Box::new(rhs), line };
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_mul(&mut self) -> Result<Expr, String> {
        let mut lhs = self.parse_unary()?;
        loop {
            let op = match self.peek().kind {
                TokKind::Star => Some("*"),
                TokKind::Slash => Some("/"),
                _ => None,
            };
            if let Some(op_str) = op {
                let line = self.bump().line;
                let rhs = self.parse_unary()?;
                lhs = Expr::BinOp { op: op_str.to_string(), lhs: Box::new(lhs), rhs: Box::new(rhs), line };
            } else {
                break;
            }
        }
        Ok(lhs)
    }

    fn parse_unary(&mut self) -> Result<Expr, String> {
        match self.peek().kind {
            TokKind::Bang => {
                let line = self.bump().line;
                let inner = self.parse_unary()?;
                Ok(Expr::UnaryOp { op: "!".to_string(), expr: Box::new(inner), line })
            }
            TokKind::Minus => {
                let line = self.bump().line;
                let inner = self.parse_unary()?;
                Ok(Expr::UnaryOp { op: "-".to_string(), expr: Box::new(inner), line })
            }
            _ => self.parse_postfix(),
        }
    }

    fn parse_postfix(&mut self) -> Result<Expr, String> {
        let mut expr = self.parse_primary()?;
        loop {
            if self.eat(TokKind::Dot) {
                let (field, line) = self.expect_ident()?;
                expr = Expr::Field { base: Box::new(expr), field, line };
            } else if self.peek().kind == TokKind::LBracket {
                let line = self.bump().line;
                let index = self.parse_expr()?;
                self.expect(TokKind::RBracket)?;
                expr = Expr::Call { module: None, callee: "$index".into(), args: vec![expr,index], line };
            } else if self.is_kw("with") {
                let line = self.bump().line;
                let updates = self.parse_record_fields()?;
                expr = Expr::RecordWith { base: Box::new(expr), updates, line };
            } else {
                break;
            }
        }
        Ok(expr)
    }

    fn parse_record_fields(&mut self) -> Result<Vec<(String, Expr)>, String> {
        self.expect(TokKind::LBrace)?;
        let mut fields = Vec::new();
        while self.peek().kind != TokKind::RBrace {
            let (fname, _) = self.expect_ident()?;
            self.expect(TokKind::Colon)?;
            let val = self.parse_expr()?;
            fields.push((fname, val));
            if !self.eat(TokKind::Comma) {
                break;
            }
        }
        self.expect(TokKind::RBrace)?;
        Ok(fields)
    }

    fn parse_call_args_positional(&mut self) -> Result<Vec<Expr>, String> {
        self.expect(TokKind::LParen)?;
        let mut args = Vec::new();
        while self.peek().kind != TokKind::RParen {
            args.push(self.parse_expr()?);
            if !self.eat(TokKind::Comma) {
                break;
            }
        }
        self.expect(TokKind::RParen)?;
        Ok(args)
    }

    fn parse_primary(&mut self) -> Result<Expr, String> {
        if self.is_kw("forall") && matches!(self.peek_n(1).kind, TokKind::Ident(_)) {
            let line = self.bump().line;
            let (name, _) = self.expect_ident()?;
            self.expect_kw("in")?;
            let lo = self.parse_expr()?;
            self.expect(TokKind::Range)?;
            let hi = self.parse_expr()?;
            self.expect(TokKind::FatArrow)?;
            let body = self.parse_expr()?;
            return Ok(Expr::Call { module: None, callee: "$forall".into(),
                args: vec![Expr::Ident { name, line },lo,hi,body], line });
        }
        let t = self.peek().clone();
        match t.kind {
            TokKind::Int(v) => { self.bump(); Ok(Expr::IntLit(v, t.line)) }
            TokKind::Duration(ms) => { self.bump(); Ok(Expr::IntLit(ms as i64, t.line)) }
            TokKind::Str(s) => { self.bump(); Ok(Expr::StrLit(s, t.line)) }
            TokKind::Ident(ref s) if s == "true" => { self.bump(); Ok(Expr::BoolLit(true, t.line)) }
            TokKind::Ident(ref s) if s == "false" => { self.bump(); Ok(Expr::BoolLit(false, t.line)) }
            TokKind::Ident(ref s) if s == "if" => {
                let iline = self.bump().line;
                let cond = Box::new(self.parse_expr()?);
                let then_expr = Box::new(self.parse_expr_block()?);
                self.expect_kw("else")?;
                let else_expr = if self.is_kw("if") {
                    Box::new(self.parse_primary()?)
                } else {
                    Box::new(self.parse_expr_block()?)
                };
                Ok(Expr::If { cond, then_expr, else_expr, line: iline })
            }
            TokKind::Ident(ref s) if s == "match" => {
                let mline = self.bump().line;
                let scrutinee = Box::new(self.parse_expr()?);
                self.expect(TokKind::LBrace)?;
                let mut arms = Vec::new();
                while self.peek().kind != TokKind::RBrace {
                    let (tag, aline) = self.expect_ident()?;
                    let binding = if self.eat(TokKind::LParen) {
                        let (b, _) = self.expect_ident()?;
                        self.expect(TokKind::RParen)?;
                        Some(b)
                    } else {
                        None
                    };
                    self.expect(TokKind::FatArrow)?;
                    let body = self.parse_expr()?;
                    arms.push(ExprMatchArm { tag, binding, body, line: aline });
                    self.eat(TokKind::Comma);
                }
                self.expect(TokKind::RBrace)?;
                Ok(Expr::Match { scrutinee, arms, line: mline })
            }
            TokKind::Ident(ref s) if s == "send" => {
                self.bump();
                let (ext, op, args) = self.parse_qualified_call()?;
                Ok(Expr::SendExpr { external: ext, op, args, line: t.line })
            }
            TokKind::Ident(name) => {
                self.bump();
                let is_upper = name.chars().next().map(|c| c.is_ascii_uppercase()).unwrap_or(false);
                if is_upper
                    && self.peek().kind == TokKind::Dot
                    && matches!(self.peek_n(1).kind, TokKind::Ident(_))
                    && self.peek_n(2).kind == TokKind::LParen
                {
                    self.bump(); // consume '.'
                    let (callee, _) = self.expect_ident()?;
                    let args = self.parse_call_args_positional()?;
                    Ok(Expr::Call { module: Some(name), callee, args, line: t.line })
                } else if is_upper && self.peek().kind == TokKind::LBrace {
                    let fields = self.parse_record_fields()?;
                    Ok(Expr::RecordLit { type_name: name, fields, line: t.line })
                } else if is_upper && self.peek().kind == TokKind::LParen {
                    self.bump();
                    let payload = self.parse_expr()?;
                    self.expect(TokKind::RParen)?;
                    Ok(Expr::Variant { tag: name, payload: TransitionPayload::Expr(Box::new(payload)), line: t.line })
                } else if !is_upper && self.peek().kind == TokKind::LParen {
                    let args = self.parse_call_args_positional()?;
                    Ok(Expr::Call { module: None, callee: name, args, line: t.line })
                } else if is_upper {
                    Ok(Expr::Variant { tag: name, payload: TransitionPayload::Unit, line: t.line })
                } else {
                    Ok(Expr::Ident { name, line: t.line })
                }
            }
            TokKind::LParen => {
                self.bump();
                let e = self.parse_expr()?;
                self.expect(TokKind::RParen)?;
                Ok(e)
            }
            _ => Err(format!("line {}: unexpected token in expression: {:?}", t.line, t.kind)),
        }
    }
}
