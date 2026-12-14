---
'xstate': patch
---

`matchesState()` and `snapshot.matches()` no longer match keys inherited from `Object.prototype`. Previously a compound state value matched any such name:

```ts
matchesState('toString', { foo: 'bar' }); // was true, now false
```

State values are now built with own properties, so a state named `__proto__` still matches correctly.
