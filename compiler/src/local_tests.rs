use crate::{checker::Checker, codegen_ts::emit_typescript, decision::Module, parser::Parser};

const TASK: &str = r#"
module Insert
version 1
external Items { call store(item: String) -> Stored(Int) }
task Insert(item: String) -> Int uses Items {
    let result: Int = await Items.store(item) as Waiting {
        Stored(answer) => resume answer
    }
    return result
}
"#;

const WRITER: &str = r#"
module Writer
version 1
external Items { call store(item: String) -> Stored(Int) }
event { Confirm(Int) }
states v1 { Holding(String) terminal Done }
machine Writer uses Items {
    init(item: String) => enter Holding(item)
    state Holding(s) {
        on Confirm(n) => { reply Items.store(s, n) enter Done }
    }
}
"#;

#[test]
fn local_calls_and_replies_use_the_same_port_and_no_host_callback() {
    for (source, action, role) in [(TASK, "call", "task"), (WRITER, "reply", "writer")] {
        let prog = Parser::parse_source(source).unwrap();
        let errors = Checker::check(&prog);
        assert!(errors.is_empty(), "{errors:?}");
        let module = Module::lower(&prog).unwrap();
        let ts = emit_typescript(&module, "example.gamma", "@gamma/runtime");
        assert!(ts.contains(&format!("transfers.push({{ kind: \"{action}\"")));
        assert!(ts.contains(&format!("local: {{ role: \"{role}\"")));
        assert!(ts.contains("signature: \"String -> Int\""));
        assert!(!ts.contains("externals.Items"));
        let control = crate::explain::explain(module.machine.as_ref().unwrap(), None).unwrap();
        assert!(control.contains(&format!("{action} Items.store")));
    }
}

#[test]
fn local_ports_reject_wrong_direction_shape_and_answer_type() {
    for (source, code) in [
        (
            TASK.replace("store(item: String)", "store(item: String, count: Int)"),
            "E0319",
        ),
        (
            TASK.replace("-> Stored(Int)", "-> Stored(Int) | Missing"),
            "E0319",
        ),
        (
            TASK.replace("Items.store(item)", "Items.store(42)"),
            "E0110",
        ),
        (
            WRITER.replace("reply Items.store(s, n)", "send Items.store(s)"),
            "E0319",
        ),
        (
            WRITER.replace("Items.store(s, n)", "Items.store(n, s)"),
            "E0110",
        ),
        (WRITER.replace("uses Items", ""), "E0319"),
        (
            WRITER.replace("reply Items.store(s, n)", "reply Items.unknown(s, n)"),
            "E0319",
        ),
        (
            TASK.replace(
                "task Insert",
                "fn forged() -> Int { send Items.store(\"x\") } task Insert",
            ),
            "E0101",
        ),
    ] {
        let prog = Parser::parse_source(&source).unwrap();
        let errors = Checker::check(&prog);
        assert!(errors.iter().any(|d| d.code == code), "{source} {errors:?}");
    }
}

#[test]
fn public_views_cover_every_state_and_produce_typed_pure_results() {
    let valid = format!("{TASK}\nview v1 -> Int {{ Waiting => 0 Returned(n) => n }}");
    let clean = Parser::parse_source(&valid).unwrap();
    assert!(Checker::check(&clean).is_empty());
    for (variant, code) in [
        (valid.replace("Waiting => 0", ""), "E0702"),
        (
            valid.replace("Waiting => 0", "Waiting | Waiting => 0"),
            "E0702",
        ),
        (valid.replace("Waiting => 0", "Waiting => now"), "E0104"),
        (valid.replace("=> n }", "=> true }"), "E0110"),
        (
            valid.replace("Waiting => 0", "Waiting(noValue) => 0"),
            "E0702",
        ),
        (valid.replace("v1 ->", "internal ->"), "E0702"),
    ] {
        let prog = Parser::parse_source(&variant).unwrap();
        let errors = Checker::check(&prog);
        assert!(
            errors.iter().any(|e| e.code == code),
            "{variant} {errors:?}"
        );
    }
}

#[test]
fn keyed_tasks_expose_scalar_admission_and_declared_views() {
    let keyed = TASK.replace("uses Items", "key item uses Items");
    let valid = format!("{keyed}\nview v1 -> Int {{ Waiting => 0 Returned(n) => n }}");
    let clean = Parser::parse_source(&valid).unwrap();
    assert!(Checker::check(&clean).is_empty());
    let module = Module::lower(&clean).unwrap();
    let ts = emit_typescript(&module, "insert.gamma", "@gamma/runtime");
    assert!(ts.contains("export function openInsert"));
    assert!(ts.contains("verify: (subject: string, evidence: number) => boolean"));
    assert!(!ts.contains("cancelAt:"));
    for variant in [
        keyed,
        valid.replace("key item", "key missing"),
        valid.replace("Insert(item: String)", "Insert(item: String, diff: Option<Int>)"),
        valid.replace("key item", "key count").replace("Insert(item: String)", "Insert(item: String, count: Int)"),
        valid.replace("task Insert", "event { Cancel(String) } task Insert"),
    ] {
        let p = Parser::parse_source(&variant).unwrap();
        let errors = Checker::check(&p);
        assert!(errors.iter().any(|d| d.code == "E0703"), "{variant} {errors:?}");
    }

    let remote = valid
        .replace("call store(item: String)", "send readonly store(item: String, timeout: Duration)")
        .replace("Stored(Int) }", "Stored(Int) | TimedOut }")
        .replace("Items.store(item)", "Items.store(item, timeout: 2s)")
        .replace("resume answer", "resume answer TimedOut => retry");
    let p = Parser::parse_source(&remote).unwrap();
    let errors = Checker::check(&p);
    assert!(errors.is_empty(), "{errors:?}");
    let ts = emit_typescript(&Module::lower(&p).unwrap(), "insert.gamma", "@gamma/runtime");
    assert!(ts.contains("return openTaskService(insertService, opts);"));
    assert!(!ts.contains("opts.writer"));
}

#[test]
fn only_worker_sends_can_depend_on_the_queued_subject() {
    let writer = WRITER.replace("machine Writer uses Items", r#"
        external Sink { send readonly read(id: String, timeout: Duration) -> DoneReading | TimedOut }
        machine Writer uses Items, Sink"#);
    let positive = "enforce owner on Sink.read(sent) from Items.store(first, next) => sent == first";
    for (source, expected) in [
        (format!("{writer} contract {{ {positive} }}"), None),
        (format!("{writer} contract {{ {} }}", positive.replace("first, next", "first, first")), Some("E0705")),
        (format!("{writer} contract {{ {} }}", positive.replace("Items.store", "Sink.read")), Some("E0705")),
        (format!("{writer} contract {{ {} }}", positive.replace("sent == first", "sent == next")), Some("E0110")),
        (format!("{TASK} contract {{ enforce bad on Items.store(s) from Items.store(f) => s == f }}"), Some("E0705")),
    ] {
        let p = Parser::parse_source(&source).unwrap();
        let errors = Checker::check(&p);
        match expected {
            Some(code) => assert!(errors.iter().any(|e| e.code == code), "{source}: {errors:?}"),
            None => assert!(errors.is_empty(), "{source}: {errors:?}"),
        }
    }
}
