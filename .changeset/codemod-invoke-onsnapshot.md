---
'@xstate/codemod': patch
---

The codemod now converts string targets in `invoke.onSnapshot`, including inside parentheses. Previously, migrated machines could fail to start.

```ts
// Before migration
const before = { invoke: { src: loader, onSnapshot: 'progress' } };

// After migration
const after = { invoke: { src: loader, onSnapshot: { target: 'progress' } } };
```
