---
'@xstate/effect': patch
---

`setupEffect().extend()` keeps existing reply and rejection schemas when you add new ones. Runtime validation now rejects reply schemas that transform values.

```ts
const base = setupEffect({ schemas: { replies: { ping: Schema.String } } });
const extended = base.extend({ schemas: { replies: { count: Schema.Number } } });
// Previously only count remained. Both ping and count are now available.
```
