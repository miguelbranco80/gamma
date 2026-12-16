// Each compiler mutation still passes ordinary TLC and the source coverage
// audit for the program handed to it. Only a comparison to the original
// program exposes the difference.
use super::*;

const DECIDE: &str = r#"
module Offers
version 1
event { Go Reset Stop }
states v1 { Open terminal Stopped terminal Elapsed }
machine Offers {
  init() => enter Open
  state Open after 30ms => Timer {
    on Stop => enter Stopped
    on Timer => enter Elapsed
    on Go | Reset => stay Open
  }
}
"#;
const CONTRACT: &str = r#"
contract {
  invariant recorded: always (seen(Timer) ==> is_terminal)
  invariant ordered: always (seen_since(Go, Reset) ==> seen(Go))
}
"#;

pub(super) fn check_projection() {
    let (p, mut base) = compile(DECIDE);
    let source = DECIDE.to_owned() + CONTRACT;
    let (q, mut owner) = compile(&source);
    let (dump, n, total) = run(&base);
    let plain = check(&p, &base, &dump, n, total).unwrap();
    let (observed, n, total) = run(&owner);
    let mut extended = check(&q, &owner, &observed, n, total).unwrap();
    plain.compare_policy(&base, &extended, &owner).unwrap();

    // Changing the tuple can turn real actions into implicit stutters.
    let (_, mut hidden) = compile(DECIDE);
    hidden.tla = hidden.tla.replace("replay_pending, seen", "replay_pending");
    let error = plain
        .compare_policy(&hidden, &extended, &owner)
        .unwrap_err();
    assert!(error.contains("fairness variables"), "{error}");

    // Both orders have reached the same ordinary state. Remove an input in
    // exactly one history and retain the other copy at that ordinary state.
    let affected: Vec<_> = extended
        .graph
        .nodes
        .iter()
        .filter_map(|(&id, node)| {
            (node.state.tag == "Open" && node.state.seen.len() == 2).then_some(id)
        })
        .collect();
    assert_eq!(affected.len(), 2);
    let id = affected[0];
    let steps = &mut extended.graph.nodes.get_mut(&id).unwrap().steps;
    let stop = steps.remove("Step_Open_Stop").unwrap();
    let error = plain.compare_policy(&base, &extended, &owner).unwrap_err();
    println!("single-history loss: {error}");
    assert!(error.contains("loses Step_Open_Stop"), "{error}");
    let steps = &mut extended.graph.nodes.get_mut(&id).unwrap().steps;
    // Keep the same number of edges but take the wrong destination.
    steps.insert("Step_Open_Stop", steps["Step_Open_Timer"]);
    assert!(plain.compare_policy(&base, &extended, &owner).is_err());
    extended
        .graph
        .nodes
        .get_mut(&id)
        .unwrap()
        .steps
        .insert("Step_Open_Stop", stop);
    plain.compare_policy(&base, &extended, &owner).unwrap();

    // Model a bug during policy attachment. Both handler bodies are
    // exchanged, so even the program the coverage auditor reads is wrong.
    let mut changed = q.clone();
    let handlers = &mut changed.machine.as_mut().unwrap().handlers[0].ons;
    let (a, b) = handlers.split_at_mut(1);
    std::mem::swap(&mut a[0].body, &mut b[0].body);
    let mutant = emit_tla(&Module::lower(&changed).unwrap(), "test.gamma").unwrap();
    let (graph, n, total) = run(&mutant);
    let swapped = check(&changed, &mutant, &graph, n, total).unwrap();
    let error = plain.compare_policy(&base, &swapped, &mutant).unwrap_err();
    println!("changed attachment: {error}");
    assert!(error.contains("no matching ordinary choice"), "{error}");

    // Matching the disjunction alone would miss this change. The
    // same extra fairness clause on both sides is sensitive to an update
    // that changes only the policy's "since" bit after Reset.
    for m in [&mut base, &mut owner] {
        m.fair_actions.insert(0, "Step_Open_Go".into());
        m.tla = m.tla.replace(
            "Fairness ==\n",
            "Fairness ==\n  /\\ WF_vars(Step_Open_Go)\n",
        );
    }
    let (dump, n, total) = run(&base);
    let plain = check(&p, &base, &dump, n, total).unwrap();
    let (observed, n, total) = run(&owner);
    let extended = check(&q, &owner, &observed, n, total).unwrap();
    let error = plain.compare_policy(&base, &extended, &owner).unwrap_err();
    println!("changed stutter: {error}");
    assert!(error.contains("fair step Step_Open_Go stutters"), "{error}");
    fair_split();
}

fn fair_split() {
    let source = r#"
module Offers
version 1
type Choice { value: Bool }
external API { send readonly poll(timeout: Duration) -> Vote(Choice) | TimedOut }
states v1 { Open terminal Done }
machine Offers uses API {
  init() => { send API.poll(timeout: 1s) enter Open }
  state Open { on API.poll::Vote | API.poll::TimedOut => enter Done }
}
"#;
    let (p, base) = compile(source);
    let (q, mut owner) = compile(
        &(source.to_string()
            + r#"
contract {
  invariant final: always (seen(API.poll::Vote where value == true) ==> is_terminal)
}
"#),
    );
    let (dump, n, total) = run(&base);
    let plain = check(&p, &base, &dump, n, total).unwrap();
    let (observed, n, total) = run(&owner);
    let extended = check(&q, &owner, &observed, n, total).unwrap();
    plain.compare_policy(&base, &extended, &owner).unwrap();

    // Change both the model and its metadata. Each recorded bit now
    // receives a separate progress guarantee from the environment.
    assert_eq!(owner.fair_actions.len(), 1);
    let group = owner.fair_actions.pop().unwrap();
    owner.fair_actions = group.split(r" \/ ").map(str::to_string).collect();
    assert_eq!(owner.fair_actions.len(), 3);
    owner.tla = owner.tla.replace(
        &format!("WF_vars({group})"),
        &owner
            .fair_actions
            .iter()
            .map(|s| format!("WF_vars({s})"))
            .collect::<Vec<_>>()
            .join("\n  /\\ "),
    );
    let (graph, n, total) = run(&owner);
    let edited = check(&q, &owner, &graph, n, total).unwrap();
    let error = plain.compare_policy(&base, &edited, &owner).unwrap_err();
    println!("separate alternatives: {error}");
    assert!(error.contains("weak fairness"), "{error}");
}
