---
'@xstate/vue': patch
'@xstate/store-vue': patch
---

A `watchEffect(...)` that sends an event no longer reruns when the state selected by `useSelector(...)`, `useActor(...)`, `useMachine(...)` or `useAtom(...)` changes later. Previously, it sent its event again, and two such effects could trigger each other until Vue reported "Maximum recursive updates exceeded".

```ts
const results = useSelector(actorRef, (snapshot) => snapshot.context.results);

// Runs again only when `props.query` changes
watchEffect(() => actorRef.send({ type: 'SEARCH', query: props.query }));
```
