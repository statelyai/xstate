---
'xstate': patch
---

`waitFor(...)` and `toPromise(...)` now settle for an actor that was already stopped. Before, they waited forever (or until the `waitFor` timeout). `waitFor` rejects with "Actor terminated without satisfying predicate" and `toPromise` resolves with `undefined`, as they do when the actor stops while they wait. The same applies when an actor that never started is stopped. If the actor stopped with an error snapshot, both reject with that error.

```ts
const actor = createActor(machine).start();
actor.stop();

await waitFor(actor, (snapshot) => snapshot.matches('ready'));
// rejects: Actor terminated without satisfying predicate
```
