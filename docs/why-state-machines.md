---
title: Why state machines?
description: Learn how explicit states make application behavior easier to understand.
---

A request represented by three independent flags can have contradictory values.

```ts
const request = {
  isLoading: false,
  hasData: true,
  hasError: true
};
```

With both `hasData` and `hasError` set, each consumer must decide whether to display the result or the error.

A state machine makes the status explicit:

```ts
const requestMachine = createMachine({
  initial: 'idle',
  states: {
    idle: { on: { load: { target: 'loading' } } },
    loading: {
      on: {
        succeed: { target: 'success' },
        fail: { target: 'failure' }
      }
    },
    success: {},
    failure: { on: { retry: { target: 'loading' } } }
  }
});
```

The request is in one state at a time. A `retry` event only has meaning in the `failure` state. The model documents the allowed behavior and rejects behavior you did not define.

## Test the allowed events

For this request, a test can send `load`, `fail`, then `retry` and assert that the machine returns to `loading`. A second test can send `retry` while the request is `idle` and assert that it stays there. Both tests use the same events as the application.

## Examples

An online payment may be `idle`, `authorizing`, `confirmed` or `declined`. While it is `authorizing`, a second `submit` event can be ignored. A `retry` event only applies after the payment is declined.

A video call may be `joining`, `connected`, `reconnecting` or `ended`. The UI, timers and network effects can follow the current state instead of checking several connection flags.

## When not to use a state machine

Do not add a state machine only to replace a value. A counter, an open menu and a single text field may be clearer as ordinary state. Use a machine when the rules between states are the important part of the problem.
