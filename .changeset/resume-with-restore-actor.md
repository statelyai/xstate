---
'xstate': patch
---

The guide for error E48 now shows how to resume a stopped actor. Save the snapshot before stopping. Use `restoreActor` in place of the removed `snapshot` option.

```ts
import { restoreActor } from 'xstate/persist';

const saved = actor.getPersistedSnapshot();
actor.stop();

// Before: createActor(machine, { snapshot: saved })
const resumed = restoreActor(machine, saved).start();
```
