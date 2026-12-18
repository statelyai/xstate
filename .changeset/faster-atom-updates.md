---
'@xstate/store': patch
---

Atom updates are faster. Writing to an atom, recomputing computed atoms, and notifying subscribers do less work and allocate less memory. Behavior is unchanged.

```ts
const count = createAtom(0);
const doubled = createAtom(() => count.get() * 2);

doubled.subscribe((value) => console.log(value));
count.set(1); // logs 2
```
