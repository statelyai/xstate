---
"xstate": patch
---

When you declare `schemas.children`, TypeScript now checks child IDs and event types in `entry` and `exit`. Previously, it could accept a misspelled child ID.

```ts
const worker = createCallbackLogic<{ type: 'ping' }>(() => {});
createMachine({
  schemas: { children: { slot: types<ActorRefFrom<typeof worker>>() } },
  entry: ({ children }) => {
    // Before, TypeScript also accepted children.solt.
    children.slot?.send({ type: 'ping' });
  }
});
```
