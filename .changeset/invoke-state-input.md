---
"xstate": patch
---

Invoke `onDone`, `onError`, `onSnapshot`, `onRejection` and `onTimeout` callbacks, and state `onDone`, `onError` and `always` transitions, now type `input` as the state's input instead of `undefined`.

```ts
loading: {
  invoke: {
    src: "lookup",
    input: ({ input }) => ({ id: input.id }),
    onDone: ({ event, input }) => {
      input.id; // string
    },
  },
},
```
