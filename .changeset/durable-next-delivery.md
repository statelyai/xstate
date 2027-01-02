---
'xstate': minor
---

Use the experimental `selectNextDelivery()` from `xstate/durable` to choose the next command or timer by its recorded time. For example, a host that wakes up late still processes a payment accepted at 900 ms before a timeout due at 1,000 ms.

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
