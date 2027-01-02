---
'@xstate/store': patch
---

When a subscriber calls `clearStorage(store)`, the event that notified it no longer writes its snapshot afterwards, also with `throttle`. Later events are saved as usual.

```ts
import { clearStorage } from '@xstate/store/persist';

store.subscribe(({ context }) => {
  if (!context.user) {
    clearStorage(store);
  }
});
```
