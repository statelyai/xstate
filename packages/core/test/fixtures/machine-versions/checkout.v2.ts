import { createMachine } from 'xstate';
import { z } from 'zod';

export const checkoutV2 = createMachine({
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
  }
});
