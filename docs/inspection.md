---
title: Inspection
description: Observe actor systems and transitions.
---

Pass an inspector to the root actor with the `inspect` option.

> **Experimental:** the inspection event types (`InspectionEvent`, `ActorInspectionEvent`, `TransitionInspectionEvent`) may change in a minor release.

```ts
const actor = createActor(machine, {
  inspect: (inspectionEvent) => {
    console.log(inspectionEvent.type, inspectionEvent);
  }
});
```

Inspection emits two event types:

| Type | Contains |
| --- | --- |
| `@xstate.actor` | Actor identity and parent information. |
| `@xstate.transition` | The event, snapshot, source, target and microsteps. |

Both event types carry `rootId`, the session ID of the root actor, and `actorRef`, the actor the event is about. Session IDs are unique across actors, so `rootId` identifies the system and `actorRef.sessionId` identifies an actor within it.

`@xstate.actor` announces every created actor: the root actor and each spawned or invoked child. It is the only topology event, so an inspector can draw the actor graph before any transition occurs.

| Property | Description |
| --- | --- |
| `parentRef` | The parent actor, or `undefined` for the root actor. |
| `id` | The actor's `id`. |
| `src` | The source logic, or its referenced string. |
| `snapshot` | The actor's initial snapshot. |

`@xstate.transition` announces a transition. Every property is always present, so an inspector can read each facet without narrowing.

| Property | Description |
| --- | --- |
| `eventType` | The event type. |
| `event` | The event that caused the transition. |
| `sourceRef` | The actor that sent the event, if any. |
| `targetRef` | The target actor, usually the same as `actorRef`. |
| `snapshot` | The resulting snapshot. |
| `microsteps` | The microstep transition definitions taken. |
| `actions` | The executed actions, as `{ type, params }`. |
| `sent` | Events sent by the actor, including events sent to itself, as `{ targetRef, targetId, event, delay, id }`. |
| `rejections` | The [rejections](rejections.md) returned by `reject(...)` for the event, as `{ source, reasons }` groups. Empty when no transition rejected the event. A partially accepted event has both `microsteps` and `rejections`. |

Callback `sendBack`, event observable values, and events mapped by `enq.listen()` or `enq.subscribeTo()` enter the source actor's mailbox before reaching the parent. The source reports a transition with the parent event in `sent`. A `createEffectEventStreamLogic` actor reports its stream items the same way.

Each transition retains the source of its own event, including events queued before the actor starts or while another transition runs. Events sent through the public `actor.send(...)` method have an `undefined` source. Child initialization transitions identify the parent as their source.

Events that could not be delivered (dead letters) are not inspection events. Observe them with the `onRejectedEvent` option on `createActor`, or subscribe later with `actor.system.onRejectedEvent(listener)`. See [dead letters](systems.md#dead-letters).

An event that no transition handled is visible without a separate event type: the `@xstate.transition` event that follows it carries the same `snapshot` reference as the previous transition and an empty `actions` list. Compare references, or use `isUnhandled()` with the pure API.

Actor stop is derivable from `snapshot.status` on the actor's final `@xstate.transition` event, so there is no separate stop event. The v5 `@xstate.event`, `@xstate.snapshot`, `@xstate.action` and `@xstate.microstep` events are gone; `@xstate.transition` carries all of them.

Use inspection for developer tools, logs and visualizers. Do not change application state from an inspector.

If an inspector throws, XState reports the error asynchronously, as it does for snapshot subscriber errors. The actor continues processing, and other inspectors still receive the event.

Use inspection to build a statechart visualizer, or to attach actor and transition details to a failed request trace.

## Inspection cheatsheet

```ts
createActor(logic, { inspect });
createActor(logic, { inspect: (event) => console.log(event) });
event.rootId; // root actor session ID
event.actorRef; // '@xstate.actor' and '@xstate.transition'
event.parentRef, event.id, event.src, event.snapshot; // '@xstate.actor'
event.event, event.snapshot, event.sourceRef, event.targetRef; // '@xstate.transition'
event.microsteps, event.actions, event.sent; // '@xstate.transition'
```

Microstep transition records contain the targets selected by function transitions. Inspection and `getMicrosteps()` expose resolved copies with a `definition` reference to the shared transition; the machine's shared transition definitions remain reusable.

For visual inspection, use [`@statelyai/sdk/inspect`](inspect-actor-systems.md#5-use-the-visual-inspector). See [Migrate to SDK inspection](migrate-inspector.md) if you use the legacy `@statelyai/inspect` package.
