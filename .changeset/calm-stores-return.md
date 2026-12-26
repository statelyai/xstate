---
'@xstate/react': patch
---

`useActor` and `useActorRef` now create a fresh actor when a component inside `<Activity>` becomes visible again and the actor runs `fromStore` or `createFSM` logic. Before, the component threw `Actor x:0 was stopped and cannot be restarted`.

```tsx
const counterLogic = fromStore({
  context: { count: 0 },
  on: { inc: (context) => ({ count: context.count + 1 }) }
});

function Counter() {
  const [snapshot, send] = useActor(counterLogic);
  return (
    <button onClick={() => send({ type: 'inc' })}>
      {snapshot.context.count}
    </button>
  );
}
```
