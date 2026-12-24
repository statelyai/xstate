---
'@xstate/store-react': patch
'@xstate/store-preact': patch
---

`useAtomState(atom)` now follows the atom when a different one is passed on a later render, like `useAtom(atom)`. Before, it kept returning and updating the first atom.

```tsx
const [name, nameAtom] = useAtomState(nameAtoms[selectedId]);
```
