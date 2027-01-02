---
title: Actor systems
description: Address actors within the same actor system.
---

Every root actor creates an actor system. Every descendant actor, invoked or spawned at any depth, belongs to that same system. The system is available as `actor.system` from the outside, and as the `system` argument inside transition, entry and exit functions.

The system holds a registry: a flat map of keys to actor references. Register an actor with `registryKey`, then look it up with `system.get(...)`.

For immutable system snapshots supporting simulation and replay, use the
experimental [pure system transition APIs](system-transitions.md).

```ts
const worker = enq.spawn(workerLogic, {
  registryKey: 'primary-worker'
});

const primaryWorker = system.get('primary-worker');
```

Use the registry for actors that must be reached across ownership boundaries, such as:

- a notification service any state in the tree can send to
- a shared connection actor used by several distant children
- a long-lived cache that outlives whichever feature spawned it

Prefer direct child references when the parent already owns the child. `children.worker` inside the parent is clearer than a registry lookup, and it is typed.

## Registering actors

A `registryKey` can be assigned in three places.

```ts
// on an invocation
invoke: { src: childLogic, registryKey: 'receiver' }

// on a spawn
enq.spawn(childLogic, { registryKey: 'receiver' })

// on the root actor
createActor(machine, { registryKey: 'root' });
```

Registration happens as soon as the actor reference exists, so keys resolve before the root actor starts. `createActor(machine).system.get('receiver')` is defined without calling `start()`.

`system.get(key)` returns the `ActorRef` or `undefined`. `system.getAll()` returns a partial map of every registered actor.

Keys are unique within a system. Registering a second actor under a key already in use errors the actor.

Entries are removed when their actor stops, whether the invocation's state is exited or the actor is stopped with `enq.stop(...)`. A parent can stop a registered child and spawn its replacement with the same key in one transition. Registry keys belonging to the stopped child and its descendants are available to the replacement. Only the claimed registry bindings transfer before the queued stop. Transferring a descendant's key does not unregister its live address. Unclaimed registry keys remain registered until their actors stop.

```ts
actor.system.get('worker'); // ActorRef
actor.send({ type: 'toggle' }); // exits the invoking state
actor.system.get('worker'); // undefined
```

Because a key can be vacant, always handle `undefined`:

```ts
on: {
  notify: ({ system, event }, enq) => {
    const notifications = system.get('notifications');
    if (notifications) {
      enq.sendTo(notifications, event);
    }
  }
}
```

## Typed registries

Declare the registry up front with `createSystem({ registry })` to get typed keys without casts. Keys map to actor logic; `system.get(key)` returns the actor reference for that logic.

```ts
const system = createSystem({
  registry: {
    receiver: receiverLogic
  }
});

const machine = system.setup().createMachine({
  invoke: { src: receiverLogic, registryKey: 'receiver' },
  on: {
    ping: ({ system }, enq) => {
      enq.sendTo(system.get('receiver'), { type: 'HELLO' });
    }
  }
});

const actor = system.createActor(machine).start();
```

`createSystem(...).setup(...)` chains into the usual [setup](setup-and-provide.md) API and carries the registry types into every machine built from it. `registryKey` is then checked against the declared registry, and the `system` argument inside transition functions is typed the same way, so no `ActorSystem<...>` cast is needed.

The system builder also owns the runtime system before any actor exists. `system.get(...)`, `system.getAll()`, `system.inspect(...)`, `system.onEmitted(...)` and `system.onRejectedEvent(...)` work on the builder and forward to the running system once the root actor is created.

```ts
const system = createSystem({ registry: { root: machine } });

system.get('root'); // undefined before createActor
const actor = system.createActor(machine, { registryKey: 'root' });
system.get('root'); // the root actor
```

### Declare what a machine needs

A machine can declare the registered actors it depends on without importing the system it will run in. Pass the registry as a type argument; no runtime registry is needed:

```ts
import type { modelMachine } from './model';

const { setup } = createSystem<{ model: typeof modelMachine }>();

export const stepMachine = setup().createMachine({
  on: {
    NEXT: ({ system }) => {
      if (system.get('model')?.getSnapshot().context.valid) {
        return { target: '.done' };
      }
    }
  },
  initial: 'editing',
  states: { editing: {}, done: {} }
});
```

The machine can then run in any system whose registry has a compatible actor under each declared key. Another system that lacks one is a type error:

```ts
createSystem({ registry: { model: modelMachine } }).createActor(stepMachine);

createSystem({ registry: { cart: cartMachine } }).createActor(stepMachine);
// Error: This machine needs a compatible 'model' in the system's registry.
```

Machines registered in a machine's `actors` are checked too. This is a type check only: `system.get('model')` is still `undefined` until that actor is created. It does not apply to `createActor(machine)`, to a system without a declared registry, to `restoreActor(...)`, or to machines passed directly as `src` without being registered.

## Observe emitted events across a system

Pass `onEmitted` to `createSystem(...)` to observe emissions from every actor created by that system, including invoked and spawned descendants:

```ts
const system = createSystem({
  onEmitted: ({ actorRef, event }) => {
    analytics.track(`${actorRef.id}.${event.type}`, event);
  }
});

const root = system.createActor(applicationMachine);
root.start();
```

The callback is registered before the first actor is created, so it receives synchronous initialization and startup emissions. Each `ActorEmission` contains the source `actorRef` and the original `event`. Give invocations explicit IDs to distinguish uses of the same actor logic. Use `actorRef.address` to distinguish actors with the same ID under different parents.

`system.onEmitted(listener)` adds a listener and returns a subscription. You can subscribe before or after creating actors:

```ts
const subscription = system.onEmitted(({ actorRef, event }) => {
  console.log(actorRef.address, event);
});

subscription.unsubscribe();
```

Listeners run in registration order before runtime delivery. A listener that throws does not prevent other listeners or delivery. Notifications describe actor emission attempts, including those handled by custom runtimes; they do not confirm successful delivery. Calling the low-level runtime operation `system.emitEvent(...)` directly performs delivery only.

Listeners apply to all roots created by the same system and remain subscribed when an actor stops. `actor.on(...)` continues to observe only that actor's emissions. Emitted events are not sent into a parent machine's business logic.

## Dead letters

`system.onRejectedEvent(listener)` subscribes to events the system could not deliver: sends to a stopped actor, events rejected at the delivery boundary and internal events sent from outside their owner. The listener receives an `EventRejection` with the `event`, `targetRef`, `targetId`, `sourceRef`, `eventOrigin`, `reason`, `issues` and `error`. It returns a subscription.

```ts
const subscription = actor.system.onRejectedEvent((rejection) => {
  console.warn(rejection.event.type, rejection.reason);
});

subscription.unsubscribe();
```

A system accepts any number of listeners, added at any time. Listeners run in registration order, and a listener that throws does not prevent the others from running. The `onRejectedEvent` option on `createActor` registers a listener the same way when the actor is created.

Application sends of reserved actor completion, actor error, actor snapshot, state completion, and execution error events are rejected with reason `internalEvent`.

## TypeScript

Without a declared registry, `system.get(key)` is untyped. Annotate the system with `ActorSystem<{ actors: { receiver: ActorRef<...> } }>` or, preferably, use `createSystem({ registry })` so keys and reference types are inferred.

## Actor systems cheatsheet

```ts
const child = enq.spawn(logic, { registryKey: 'service' });
const service = system.get('service');
const all = system.getAll();
const subscription = system.onRejectedEvent((rejection) => {});
const emissions = system.onEmitted(({ actorRef, event }) => {});

const system = createSystem({ registry: { service: logic, root: machine } });
const actor = system.createActor(machine, { registryKey: 'root' }).start();
```
