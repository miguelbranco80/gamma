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
