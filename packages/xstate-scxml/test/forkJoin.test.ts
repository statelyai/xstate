import { expect, it } from 'vitest';
import { createActor, createMachine } from 'xstate';
import { createMachineFromSCXML } from '../src/index.ts';

it.each(['PAID', 'RESERVED'])(
  'matches SCXML multi-target entry and parallel completion with %s first',
  (first) => {
    const native = createActor(
      createMachine({
        initial: 'cart',
        states: {
          cart: { on: { CHECKOUT: { target: 'begin' } } },
          begin: {
            type: 'fork',
            target: ['checkout.payment.card', 'checkout.stock.checking']
          },
          checkout: {
            type: 'parallel',
            states: {
              payment: {
                initial: 'choosing',
                states: {
                  choosing: {},
                  card: { on: { PAID: { target: '#ready' } } }
                }
              },
              stock: {
                initial: 'idle',
                states: {
                  idle: {},
                  checking: { on: { RESERVED: { target: '#ready' } } }
                }
              }
            }
          },
          ready: { id: 'ready', type: 'join', target: 'shipping' },
          shipping: {}
        }
      })
    ).start();
    const imported = createActor(
      createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="cart">
      <state id="cart"><transition event="CHECKOUT" target="card checking"/></state>
      <parallel id="checkout">
        <state id="payment" initial="choosing">
          <state id="choosing"/>
          <state id="card"><transition event="PAID" target="paid"/></state>
          <final id="paid"/>
        </state>
        <state id="stock" initial="idle">
          <state id="idle"/>
          <state id="checking"><transition event="RESERVED" target="reserved"/></state>
          <final id="reserved"/>
        </state>
        <transition event="done.state.checkout" target="shipping"/>
      </parallel>
      <state id="shipping"/>
    </scxml>
  `)
    ).start();

    for (const actor of [native, imported]) {
      actor.send({ type: 'CHECKOUT' });
      expect(actor.getSnapshot().value).toEqual({
        checkout: { payment: 'card', stock: 'checking' }
      });
      actor.send({ type: first });
    }
    // A native join uses its key for each waiting region. SCXML finals have distinct IDs.
    expect(native.getSnapshot().value).toEqual({
      checkout:
        first === 'PAID'
          ? { payment: 'ready', stock: 'checking' }
          : { payment: 'card', stock: 'ready' }
    });
    expect(imported.getSnapshot().value).toEqual({
      checkout:
        first === 'PAID'
          ? { payment: 'paid', stock: 'checking' }
          : { payment: 'card', stock: 'reserved' }
    });
    for (const actor of [native, imported]) {
      actor.send({ type: first === 'PAID' ? 'RESERVED' : 'PAID' });
      expect(actor.getSnapshot().value).toBe('shipping');
      actor.stop();
    }
  }
);
