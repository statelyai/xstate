---
'@xstate/store-solid': patch
---

The Solid `useAtom` comparator now receives the selected type for both values. Previously, TypeScript required an extra check for `undefined` even when the selector always returned a profile.

```ts
const profile = useAtom(
  userAtom,
  (user) => user.profile,
  (previous, next) => previous.id === next.id
);
```
