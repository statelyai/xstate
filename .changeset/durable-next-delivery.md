---
'xstate': minor
---

Add the experimental `selectNextDelivery()` to `xstate/durable`. Durable hosts can use it to order accepted commands against pending timers, by recorded time instead of arrival order.

```ts
import { selectNextDelivery } from 'xstate/durable';

const next = selectNextDelivery({
  commands: [{ acceptedAt: 900, event: { type: 'pay' } }],
  timers: [{ dueAt: 1_000, event: { type: 'xstate.timer', id: 'expire' } }],
  now: 5_000
});
// { type: 'command', command: { acceptedAt: 900, event: { type: 'pay' } } }
```

The earliest time goes first, and a timer wins an exact tie. When nothing is ready, the result is `{ type: 'wait', wakeAt }`.
