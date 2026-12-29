#[derive(xstate::StateKey, Clone, Copy)]
#[allow(non_camel_case_types, dead_code)]
enum Odd<const N: usize> {
    r#type,
    #[state(rename = r"a\.b")]
    Dotted,
}

#[derive(xstate::EventType)]
#[allow(non_camel_case_types, dead_code)]
enum RawEvent {
    r#move(u8),
}

#[test]
fn raw_names_generics_and_escaped_dots() {
    use xstate::{EventType as _, StateKey as _};
    assert_eq!(Odd::<3>::r#type.key(), "type");
    assert_eq!(Odd::<3>::Dotted.key(), r"a\.b");
    assert_eq!(RawEvent::r#move(1).event_type(), "move");
    assert_eq!(RawEvent::MOVE.event_type(), "move");
}

use xstate::{EventKey, EventType, StateKey, Transition};

#[derive(EventType)]
enum Plain {
    Submit,
    FileAdded { _name: String },
    Resized(#[allow(dead_code)] u32, #[allow(dead_code)] u32),
}

#[derive(EventType)]
#[event(rename_all = "dot.case")]
enum Dotted {
    FileAdded,
    #[event(rename = "*.custom")]
    Renamed,
}

#[derive(EventType)]
#[event(rename_all = "camelCase")]
enum Camel<T> {
    AddItem(T),
}

#[derive(EventType)]
#[event(rename_all = "SCREAMING_SNAKE_CASE")]
enum Loud {
    AddItem,
}

#[test]
fn variants_name_event_types() {
    assert_eq!(Plain::Submit.event_type(), "Submit");
    assert_eq!(
        Plain::FileAdded {
            _name: String::new()
        }
        .event_type(),
        "FileAdded"
    );
    assert_eq!(Plain::Resized(1, 2).event_type(), "Resized");
    assert_eq!(Plain::TYPES, ["Submit", "FileAdded", "Resized"]);
}

#[test]
fn rename_rules_apply() {
    assert_eq!(Dotted::FileAdded.event_type(), "file.added");
    assert_eq!(Dotted::Renamed.event_type(), "*.custom");
    assert_eq!(Camel::AddItem(1).event_type(), "addItem");
    assert_eq!(Loud::AddItem.event_type(), "ADD_ITEM");
}

#[test]
fn strings_are_events_too() {
    assert_eq!("go".event_type(), "go");
    assert!(<&str as EventType>::TYPES.is_empty());
}

#[test]
fn each_variant_gets_a_typed_key() {
    // The payload type is part of the key's type.
    let submit: EventKey<Plain, ()> = Plain::SUBMIT;
    let file_added: EventKey<Plain, Plain> = Plain::FILE_ADDED;
    let add_item: EventKey<Camel<u8>, u8> = Camel::ADD_ITEM;
    assert_eq!(submit.event_type(), "Submit");
    assert_eq!(file_added.event_type(), "FileAdded");
    assert_eq!(add_item.event_type(), "addItem");
    assert_eq!(Dotted::FILE_ADDED.event_type(), "file.added");
}

#[derive(Clone, Copy, StateKey)]
#[state(rename_all = "snake_case")]
enum Screen {
    SignIn,
    #[state(rename = "home")]
    Dashboard,
}

#[test]
fn state_keys_name_states() {
    assert_eq!(Screen::SignIn.key(), "sign_in");
    assert_eq!(String::from(Screen::Dashboard), "home");
    assert_eq!(
        Transition::<()>::from(Screen::SignIn),
        Transition::to("sign_in")
    );
}
