import { createMachine } from 'xstate';
import { z } from 'zod';

export const checkoutV1 = createMachine({
  id: 'checkout',
  version: '1',
  schemas: {
    context: z.object({ count: z.number() })
  },
  context: { count: 1 },
  initial: 'cart',
  states: {
    cart: { on: { pay: { target: 'payment' } } },
    payment: {}
  }
});
