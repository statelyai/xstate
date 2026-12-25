---
'xstate': patch
---

The bundled docs for error E48 now point to `restoreActor(...)` from `xstate/persist` instead of the removed `snapshot` option. To resume an actor later, save its snapshot before calling `stop()` and restore it:

```ts
import { restoreActor } from 'xstate/persist';

const persisted = actor.getPersistedSnapshot();
actor.stop();

const resumed = restoreActor(machine, persisted).start();
```
