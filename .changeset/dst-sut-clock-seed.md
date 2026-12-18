---
"@xstate/test": minor
---

`@xstate/test` now works with SUTs on fake timers, Effect's `TestClock`, and deterministic simulation runtimes such as tear:

- In `mode: 'executed'`, the runner calls the SUT session's `advance(ms)` whenever the model's clock moves, including the `after` steps `testPaths()` walks, so the SUT keeps time with the model.
- `sut.create()` and `reference.create()` receive `context.seed`, a per-run seed. Shrink attempts reuse the failing run's seed, and both the failure's `fixture` and fast-check's `seed`/`path` replay restore it.
- Executed-mode steps and the one-second wait for SUT outputs no longer stall when the SUT installs fake timers.
- An error thrown while advancing the SUT's clock fails the run with a replayable fixture.

```ts
sut: {
  create: ({ seed }) => {
    dst.configure({ seed: BigInt(seed) });
    const app = new Autosave();
    return {
      send: () => app.edit(),
      read: () => app.state(),
      advance: async (ms) => {
        await dst.advanceMs(ms);
        return [];
      }
    };
  },
  projectModel: (snapshot) => snapshot.context
}
```
