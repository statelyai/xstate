use xstate::EventType;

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
