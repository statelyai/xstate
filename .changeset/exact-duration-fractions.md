---
"xstate": patch
---

Fractions in ISO 8601 and compound shorthand durations now convert exactly, so equivalent spellings schedule the same delay:

```ts
after: { 'PT1.001S': { target: 'done' } }; // was 1000.9999999999999 ms, now 1001
after: { '1.025m': { target: 'done' } }; // was 61499.99999999999 ms, now 61500
```

An ISO 8601 duration whose value overflows to `Infinity`, such as `'PT99999…9S'`, is now rejected like the other formats, instead of being accepted as an infinite delay.
