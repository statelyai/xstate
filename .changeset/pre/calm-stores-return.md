---
'@xstate/react': patch
---

When React shows a hidden `Activity` again, `useActor` and `useActorRef` now replace stopped actors even if their snapshots still say `active`. Previously, restarting an actor created with `createFSM` or `fromStore` could throw.

```tsx
const logic = createFSM({ initial: 'idle', states: { idle: {} } });

function Panel() {
  const [snapshot] = useActor(logic);
  return <span>{snapshot.value}</span>;
}
```
