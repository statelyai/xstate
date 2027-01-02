---
'xstate': patch
---

Restoring an async, callback, observable, or step actor no longer changes the persisted snapshot passed to `restoreActor(...)`. A frozen snapshot, such as one read from an Immer or Redux Toolkit store, now resumes instead of failing with a `TypeError`.

```ts
const persisted = reduxStore.getState().upload; // frozen

const actor = restoreActor(uploadLogic, persisted).start();
// Before: status 'error' ("Cannot assign to read only property 'status'")
// Now: the upload runs again and the actor completes
```
