---
'@xstate/store': major
---

Move `fromStore` to `@xstate/store/xstate`. Store and atom imports from `@xstate/store` now typecheck without installing XState. Install XState v6 when using the actor adapter.

```ts
import { fromStore } from '@xstate/store/xstate';
```

Store extensions also typecheck in Node-only applications without DOM declarations.
