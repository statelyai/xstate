//! The `machine!` macro reads the targets of transition functions.

use xstate::{machine, BuildError, EventType, Machine, StateKey, Transition};

#[derive(EventType)]
enum Event {
    Pay(u32),
    Cancel,
}

#[derive(StateKey, Clone, Copy)]
enum Step {
    Cart,
    Paid,
    Refused,
}

#[test]
fn targets_in_functions_are_drawn() {
    let machine = machine!(Machine::<u32, Event>::builder("checkout", 0)
        .initial(Step::Cart)
        .state(Step::Cart, |s| {
            s.on_with(Event::PAY, |total, amount, _| {
                if amount >= total {
                    Some(Transition::to(Step::Paid).context(0))
                } else {
                    Some(Transition::to("Refused"))
                }
            })
            .on_with(Event::CANCEL, |_, _, _| Some(Transition::stay()))
        })
        .state(Step::Paid, |s| s)
        .state(Step::Refused, |s| s.always_with(|total, _| {
            let next = if *total == 0 { "Paid" } else { "Cart" };
            Some(Transition::to(next))
        }))
        .build())
    .unwrap();
    assert_eq!(
        machine.to_mermaid(),
        r#"stateDiagram-v2
    state "Cart" as s1
    state "Paid" as s2
    state "Refused" as s3
    [*] --> s1
    s1 --> s2: Pay
    s1 --> s3: Pay
    note right of s3: In code: always
"#
    );
}

#[test]
fn a_target_that_does_not_exist_is_refused_when_the_machine_is_built() {
    let built = machine!(Machine::<(), Event>::builder("m", ())
        .initial("a")
        .state("a", |s| s.on_with(Event::CANCEL, |_, _, _| Some(
            Transition::to("nowhere")
        )))
        .build());
    assert!(
        matches!(built, Err(BuildError::UnknownTarget { .. })),
        "{built:?}"
    );
}

#[test]
fn the_events_are_used() {
    let _ = (Event::Pay(1), Event::Cancel);
}
