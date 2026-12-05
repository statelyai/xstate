---
title: Cancel async work
description: Stop invoked async logic when the machine leaves its state.
---

Invoked actors follow the lifecycle of the state that invokes them. Leaving the state stops the actor.

```ts
import { createActor, createAsyncLogic, createMachine, types } from 'xstate';

const uploadFile = createAsyncLogic<void, { file: File }>({
  run: async ({ input, signal }) => {
    const response = await fetch('/api/upload', {
      method: 'POST',
      body: input.file,
      signal
    });
    if (!response.ok) throw new Error(`Upload failed: ${response.status}`);
  }
});

const uploadMachine = createMachine({
  schemas: { input: types<{ file: File }>(), context: types<{ file: File }>() },
  context: ({ input }) => ({ file: input.file }),
  initial: 'idle',
  states: {
    idle: { on: { upload: { target: 'uploading' } } },
    uploading: {
      invoke: {
        src: uploadFile,
        input: ({ context }) => ({ file: context.file }),
        onDone: { target: 'complete' },
        onError: { target: 'failed' }
      },
      on: { cancel: { target: 'idle' } }
    },
    complete: { type: 'final' },
    failed: { on: { retry: { target: 'uploading' } } }
  }
});
```

Sending `cancel` leaves `uploading`. XState aborts the async actor's `signal`. Pass that signal to APIs such as `fetch`.

## Cancel an upload in progress

```ts
const actor = createActor(uploadMachine, {
  input: { file: new File(['draft'], 'draft.txt') }
}).start();

actor.send({ type: 'upload' });
actor.send({ type: 'cancel' });
console.log(actor.getSnapshot().value); // 'idle'
actor.stop();
```

The stopped child cannot take `onDone` or `onError` on the parent. Aborting the client request does not undo bytes the server already received. If the server needs to discard a partial upload, give it an explicit operation for that purpose.

To test cancellation, replace the upload with a pending request and capture its signal. Send `cancel` and assert that `signal.aborted` is true and the parent is `idle`. Send `upload` again to start a fresh child.
