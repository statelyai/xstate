---
'xstate': patch
---

A parent can stop a child and start its replacement with the same registry key in one transition. Previously, the replacement could fail with a duplicate key error.

```js
const restart = ({ children }, enq) => {
  enq.stop(children.worker);
  enq.spawn(workerLogic, { id: 'worker', registryKey: 'worker' });
};
```
