---
'@xstate/store': patch
---

Fix derived atoms that read a source atom next to another atom derived from it. Without subscribers, the first read after the source changed could mix old and new values.

```ts
const theme = createAtom(() => (dark.get() ? 'dark' : 'light'));
const label = createAtom(() => `${theme.get()} ${dark.get()}`);

theme.get(); // 'light'
// the source behind `dark` changes to true
label.get(); // 'dark true', was 'light true'
```

Subscribing at that point could also miss later updates.
