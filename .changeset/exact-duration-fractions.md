---
"xstate": patch
---

Fractions in ISO 8601 and compound shorthand durations now convert exactly.
Each component is scaled on its digits and rounded once, instead of multiplying
an already rounded fraction by its unit:

```ts
after: { 'PT1.001S': { target: 'done' } }; // was 1000.9999999999999 ms, now 1001
after: { '1.025m': { target: 'done' } }; // was 61499.99999999999 ms, now 61500
```

`'1.001s'` already scheduled 1001 ms, so these spellings now agree with it.

The plain seconds form is otherwise unchanged: it still truncates after three
fractional digits, so `'1.0005s'` stays 1000 ms while `'PT1.0005S'` is 1000.5 ms.
