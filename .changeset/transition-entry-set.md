---
'xstate': minor
---

`xstate/graph` exports `getTransitionEntrySet(transition)` and `getInitialStateNodes(stateNode)`. `getTransitionEntrySet()` returns the state nodes a transition enters, computed with the same rules XState uses when it takes the transition:

```ts
import { getMicrosteps, initialTransition } from 'xstate';
import { getTransitionEntrySet } from 'xstate/graph';

const [snapshot] = initialTransition(machine);
const [[, , [taken]]] = getMicrosteps(machine, snapshot, { type: 'SUBMIT' });

getTransitionEntrySet(taken).map((stateNode) => stateNode.id);
```

Resolved function transitions returned by `getMicrosteps()` now carry the `reenter` value the function returned.
