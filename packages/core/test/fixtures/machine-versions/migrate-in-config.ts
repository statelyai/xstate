import { createActor, createMachine } from 'xstate';
import { restoreActor } from 'xstate/persist';
import { z } from 'zod';

const checkout = createMachine({
  id: 'checkout',
  version: '2',
  schemas: {
    context: z.object({ quantity: z.number(), coupon: z.string().nullable() })
  },
  context: { quantity: 1, coupon: null },
  initial: 'cart',
  states: {
    cart: { on: { pay: { target: 'paying' } } },
    paying: {}
  },
  migrate: (persisted, fromVersion) => {
    if (fromVersion === '1') {
      return {
        ...persisted,
        // v1 named the state `payment`; v2 calls it `paying`.
        value: persisted.value === 'payment' ? 'paying' : persisted.value,
        // v1 stored `count`; v2 stores `quantity` and a coupon.
        context: { quantity: persisted.context.count, coupon: null },
        machine: { id: 'checkout', version: '2' }
      };
    }
    throw new Error(`Cannot migrate checkout from version ${fromVersion}`);
  }
});

export function restoreCheckout(stored: string) {
  const actor = restoreActor(checkout, JSON.parse(stored));
  // A snapshot that `migrate` rejects restores into an `'error'` actor.
  if (actor.getSnapshot().status === 'error') {
    return createActor(checkout).start();
  }
  return actor.start();
}
