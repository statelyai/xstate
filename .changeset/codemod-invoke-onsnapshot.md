---
'@xstate/codemod': patch
---

`xstate-codemod migrate` now wraps string targets under `invoke.onSnapshot`, as it already does for `onDone` and `onError`. Before, the string was left in place and creating the migrated machine threw.

```ts
// before
invoke: { src: loader, onSnapshot: 'progress' }

// after
invoke: { src: loader, onSnapshot: { target: 'progress' } }
```
