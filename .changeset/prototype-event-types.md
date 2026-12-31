---
'@xstate/store': patch
---

Stores now ignore unhandled events named after inherited properties. Previously, a store could call an inherited method as an event handler. You can still define a handler with that name.

```js
const counter = createStore({ context: { count: 0 }, on: {} });
counter.send({ type: 'toString' });
counter.getSnapshot().context.count; // 0
```
