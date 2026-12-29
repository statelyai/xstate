/// An event a machine can receive.
///
/// Derive it for an enum with one variant per event:
///
/// ```
/// use xstate::EventType;
///
/// #[derive(EventType)]
/// enum Event {
///     Toggle,
///     #[event(rename = "volume.set")]
///     SetVolume { level: u8 },
/// }
///
/// assert_eq!(Event::Toggle.event_type(), "Toggle");
/// assert_eq!(Event::SetVolume { level: 3 }.event_type(), "volume.set");
/// assert_eq!(Event::TYPES, ["Toggle", "volume.set"]);
/// ```
pub trait EventType {
    /// Every event type this Rust type can produce.
    ///
    /// When this list is not empty, building a machine fails if a state
    /// listens for an event type that is not in it. The derive macro fills it
    /// in. Leave it empty to skip that check.
    const TYPES: &'static [&'static str] = &[];

    /// The name states use to listen for this event, such as `"submit"`.
    fn event_type(&self) -> &str;
}

impl EventType for &'static str {
    fn event_type(&self) -> &str {
        self
    }
}

impl EventType for String {
    fn event_type(&self) -> &str {
        self
    }
}

/// How well an event descriptor such as `"pointer.*"` matches an event type.
/// `None` means no match. A higher number is a more specific match.
pub(crate) fn descriptor_score(descriptor: &str, event_type: &str) -> Option<usize> {
    if descriptor == event_type {
        return Some(usize::MAX);
    }
    if descriptor == "*" {
        return Some(0);
    }
    let prefix = descriptor.strip_suffix(".*")?;
    let rest = event_type.strip_prefix(prefix)?;
    (rest.is_empty() || rest.starts_with('.')).then_some(prefix.len() + 1)
}

pub(crate) fn is_wildcard(descriptor: &str) -> bool {
    descriptor == "*" || descriptor.ends_with(".*")
}
