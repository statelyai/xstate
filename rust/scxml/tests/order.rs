//! Charts of our own for orders the SCION set does not pin down.

use std::path::Path;
use std::time::Duration;

use xstate::{Actor, ActorOptions, SimulatedClock};
use xstate_scxml_tests::{leaves, xml, Ev, Session};

/// Runs `chart`, sends `go` then `check`, and returns the states it ends in.
fn after_go(chart: &str) -> Vec<String> {
    let (_session, machine) =
        Session::new(xml::parse(chart).unwrap(), Path::new("."), None).expect("the chart builds");
    let clock = SimulatedClock::new();
    let actor = Actor::with_options(machine, ActorOptions::new().clock(clock.clone())).start();
    clock.advance(Duration::ZERO);
    for name in ["go", "check"] {
        actor.send(Ev::named(name));
        clock.advance(Duration::ZERO);
    }
    leaves(actor.snapshot().value())
}

fn chart(first: &str, second: &str) -> String {
    format!(
        r#"<scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="p">
  <datamodel><data id="x" expr="0"/></datamodel>
  <parallel id="p">
    <transition event="check" cond="x === 2" target="pass"/>
    <transition event="check" target="fail"/>
    <state id="r1" initial="a">
      <state id="a"><transition event="go" target="b">{first}</transition></state>
      <state id="b"/>
    </state>
    <state id="r2" initial="c">
      <state id="c"><transition event="go" target="d">{second}</transition></state>
      <state id="d"/>
    </state>
  </parallel>
  <state id="pass"/>
  <state id="fail"/>
</scxml>"#
    )
}

#[test]
fn transition_content_runs_in_document_order_across_regions() {
    let script = "<script>x = 1</script>";
    let assign = r#"<assign location="x" expr="x + 1"/>"#;
    // The first region sets 1, then the second adds 1.
    assert_eq!(after_go(&chart(script, assign)), ["pass"]);
    // The other way round the script overwrites the sum.
    assert_eq!(after_go(&chart(assign, script)), ["fail"]);
    assert_eq!(
        after_go(&chart(script, "<script>x = x + 1</script>")),
        ["pass"]
    );
}
