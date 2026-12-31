---
"xstate": patch
"@xstate/effect": patch
"@xstate/scxml": patch
---

Parallel states keep each region's output until the last region finishes, including nested parallel regions.

```ts
// The upload region finishes first with 'saved'. Validation finishes later.
onDone: ({ event }) => {
  // Before, event.output.upload could be undefined.
  // Now, event.output.upload is 'saved'.
  return { target: 'ready' };
}
```

Graph traversal distinguishes snapshots with different region outputs. Existing Effect schemas preserve JSON region outputs.

Imported SCXML parallel completion events leave `_event.data` undefined. Compound state completion still carries `<donedata>`.
