---
'xstate': patch
---

Paths generated from an event list now keep the types of the invoke completion, invoke error and delay events in that list. This applies to `getShortestPaths()`, `getSimplePaths()` and `getAdjacencyMap()`. `getPathsFromEvents()` now accepts these events too.

```ts
const paths = getShortestPaths(machine, {
  events: [
    { type: 'SUBMIT', value: 1 },
    { type: 'xstate.done.actor', actorId: 'payment' }
  ]
});

for (const { event } of paths.at(-1)!.steps) {
  if (event.type === 'xstate.done.actor') {
    event.actorId; // string
  }
}
```
