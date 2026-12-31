---
'xstate': patch
---

`enq.ask` now reports `ActorStoppedError` without sending a request to a stopped, completed or failed actor. If the actor failed, both `actor.ask` and `enq.ask` now preserve the original error.

```ts
try {
  await actor.ask({ type: 'ping' });
} catch (error) {
  if (error instanceof ActorStoppedError) {
    // Before, a previous failure was lost. Now cause holds that error.
    console.error(error.cause);
  }
}
```
