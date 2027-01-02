---
'xstate': patch
---

Stopping an invoked actor or handling its failure now cancels its timeout, even if the invoking state stays active. Reusing the child ID no longer transfers that timeout to a replacement.

When restoring an older snapshot, XState can apply the original timeout to a replacement with the same ID and source. If a function selects the source, XState does not rerun it during restore. A replacement with the same ID may then inherit the timeout even if its saved source differs.

```ts
// Inside a transition, stop the original invocation and reuse its ID.
enq.stop(children.worker);
enq.spawn(workerLogic, { id: 'worker' });
// The original timeout no longer fires for this replacement.
```
