---
'@xstate/test': minor
---

`propertyTest()` can now check the SUT's replies and run events concurrently.

- `sut.accepted(result, event)` reads `send()`'s result and must return `true` for events the model handles and `false` for off-model ones. A SUT that says `ok` to a forbidden request (or refuses an allowed one) now fails, even when its state does not change.
- `concurrency: 2` (up to 4, `mode: 'pure'`) generates rounds of events sent in the same tick. A round passes when some order of its events explains the replies and the observation, which finds races such as check-then-write.

```ts
await propertyTest(bookingMachine, {
  mode: 'pure',
  concurrency: 2,
  events,
  sut: {
    create: () => {
      const service = createBookingService();
      return {
        send: (event) => service[event.type](event), // returns { ok, reason? }
        read: () => service.view()
      };
    },
    accepted: (result) => (result as { ok: boolean }).ok,
    projectModel: (snapshot) => project(snapshot.context)
  }
});
```
