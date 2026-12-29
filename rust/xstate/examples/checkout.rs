//! A checkout that charges a card with an invoked future, retries a declined
//! charge after a delay, and emits a receipt.
//!
//! ```sh
//! cargo run --example checkout --features tokio
//! ```

use std::time::Duration;

use xstate::{Actor, ActorOptions, Child, EventType, Machine, TokioSpawner, Transition};

#[derive(Clone, Debug)]
struct Cart {
    total_cents: u32,
    attempts: u32,
    charge_id: Option<String>,
}

#[derive(Debug, EventType)]
enum Event {
    AddItem { price_cents: u32 },
    Pay,
    Charged(Result<String, String>),
}

struct Receipt {
    charge_id: String,
    total_cents: u32,
}

/// Stands in for a payment API. The first attempt fails.
async fn charge(total_cents: u32, attempt: u32) -> Result<String, String> {
    tokio::time::sleep(Duration::from_millis(50)).await;
    if attempt == 1 {
        Err("card declined".to_owned())
    } else {
        Ok(format!("ch_{total_cents}_{attempt}"))
    }
}

fn checkout() -> Machine<Cart, Event, Option<String>> {
    let empty = Cart {
        total_cents: 0,
        attempts: 0,
        charge_id: None,
    };

    Machine::<Cart, Event>::builder("checkout", empty)
        .initial("shopping")
        .state("shopping", |s| {
            s.on_with("AddItem", |cart, event, _enq| {
                let Event::AddItem { price_cents } = event else {
                    return None;
                };
                Some(Transition::stay().context(Cart {
                    total_cents: cart.total_cents + price_cents,
                    ..cart.clone()
                }))
            })
            .on_with("Pay", |cart, _event, _enq| {
                // Returning `None` refuses the event: an empty cart cannot pay.
                (cart.total_cents > 0).then(|| Transition::to("paying"))
            })
        })
        .state("paying", |s| {
            s.tag("busy")
                .initial("charging")
                .state("charging", |s| {
                    s.entry(|cart, enq| {
                        let attempt = cart.attempts + 1;
                        enq.action(move || println!("  charging, attempt {attempt}"));
                    })
                    .invoke(
                        Child::future("charge", |cart: &Cart| {
                            charge(cart.total_cents, cart.attempts + 1)
                        })
                        .on_done(Event::Charged),
                    )
                    .on_with("Charged", |cart, event, enq| {
                        let Event::Charged(result) = event else {
                            return None;
                        };
                        let attempts = cart.attempts + 1;
                        match result {
                            Ok(charge_id) => {
                                enq.emit(Receipt {
                                    charge_id: charge_id.clone(),
                                    total_cents: cart.total_cents,
                                });
                                Some(Transition::to("#paid").context(Cart {
                                    attempts,
                                    charge_id: Some(charge_id.clone()),
                                    ..cart.clone()
                                }))
                            }
                            Err(reason) => {
                                let reason = reason.clone();
                                enq.action(move || println!("  charge failed: {reason}"));
                                Some(Transition::to("declined").context(Cart {
                                    attempts,
                                    ..cart.clone()
                                }))
                            }
                        }
                    })
                })
                .state("declined", |s| {
                    s.after(Duration::from_millis(200), "charging")
                })
        })
        .state("paid", |s| s.id("paid").final_state())
        .build_with_output(|cart| cart.charge_id.clone())
        .expect("the checkout machine is valid")
}

#[tokio::main]
async fn main() {
    let actor = Actor::with_options(
        checkout(),
        ActorOptions::new().spawner(TokioSpawner::current()),
    );
    actor.subscribe(|snapshot| println!("{}", snapshot.value()));
    actor.on::<Receipt>(|receipt| {
        println!(
            "  receipt {} for {} cents",
            receipt.charge_id, receipt.total_cents
        )
    });
    actor.start();

    assert!(!actor.can(&Event::Pay));
    actor.send(Event::AddItem { price_cents: 1250 });
    actor.send(Event::AddItem { price_cents: 400 });
    actor.send(Event::Pay);

    let done = actor
        .wait_for(|snapshot| snapshot.is_done())
        .await
        .expect("the checkout finishes");
    println!("paid {} cents", done.context().total_cents);
    println!("output: {:?}", actor.output());
}
