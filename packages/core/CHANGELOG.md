# xstate

## 6.0.0-beta.17

### Minor Changes

- 6e92908: Use the experimental `selectNextDelivery()` from `xstate/durable` to choose the next command or timer by its recorded time. For example, a host that wakes up late still processes a payment accepted at 900 ms before a timeout due at 1,000 ms.
  
  ```ts
  import { selectNextDelivery } from 'xstate/durable';
  
  const next = selectNextDelivery({
    commands: [{ acceptedAt: 900, event: { type: 'pay' } }],
    timers: [{ dueAt: 1_000, event: { type: 'xstate.timer', id: 'expire' } }],
    now: 5_000
  });
  // { type: 'command', command: { acceptedAt: 900, event: { type: 'pay' } } }
  ```
  
  The earliest time goes first, and a timer wins an exact tie. When nothing is ready, the result is `{ type: 'wait', wakeAt }`.

### Patch Changes

- 3b3433c: `enq.ask` now reports `ActorStoppedError` without sending a request to a stopped, completed or failed actor. If the actor failed, both `actor.ask` and `enq.ask` now preserve the original error.
  
  ```ts
  try {
    await actor.ask({ type: 'ping' });
  } catch (error) {
    if (error instanceof ActorStoppedError) {
      // Before, a previous failure was lost. Now cause holds that error.
      console.error(error.cause);
    }
  }
  ```
- d4e32b0: `machineFromJSON` now restores state completion transitions and the machine's iteration limit. Previously, it rejected `onDone` and `options` in JSON that `machineToJSON` produced.
  
  ```ts
  const machine = createMachine({
    options: { maxIterations: 1000 },
    initial: 'work',
    states: {
      work: {
        initial: 'done',
        states: { done: { type: 'final' } },
        onDone: { target: 'shipped' }
      },
      shipped: {}
    }
  });
  const json = JSON.parse(JSON.stringify(machineToJSON(machine)));
  const restored = machineFromJSON(json);
  createActor(restored).start().getSnapshot().value; // 'shipped'
  ```
- 9d80836: When a history target resolves to an active region, the region keeps its invoked actors and its siblings keep their current states. This also works when one history state defaults to another.
  
  ```ts
  const machine = createMachine({
    type: 'parallel',
    on: { RESET: { target: '.hist' } },
    states: {
      player: {
        invoke: { src: playerLogic },
        initial: 'paused',
        states: { paused: {}, playing: {} }
      },
      volume: {},
      hist: { type: 'history', target: 'player' }
    }
  });
  
  const actor = createActor(machine).start();
  actor.send({ type: 'RESET' });
  // Before, entering player again could cause a duplicate actor ID error.
  // Now player returns to paused and the same player actor keeps running.
  ```
- ae88710: Snapshots with recorded history now serialize state IDs. Previously, `JSON.stringify` could throw a circular reference error.
  
  ```ts
  const json = JSON.stringify(actor.getSnapshot());
  const snapshot = machine.resolveState(JSON.parse(json));
  // A transition to a history state resumes the recorded state.
  ```
- 3cbe184: Durable checkpoints preserve child sessions when you pin `executionId`. Previously a restart could renumber a finished child and discard its queued reply.
  
  ```ts
  // Both hosts use the same executionId.
  const saved = execution.checkpoint(snapshot);
  const [restored] = restartedExecution.restore(saved);
  // The parent accepts the queued reply and ignores replies from replaced children.
  ```
- fe3cc2d: The migration tools use the same prerelease tag as the installed XState CLI.
  
  ```sh
  # With XState 6 beta, this used to run @xstate/codemod@latest.
  # It now runs @xstate/codemod@beta.
  xstate migrate src --dry
  ```
- 70fd50c: Final states ignore `always` and warn in development.
  
  ```ts
  states: {
    done: { type: 'final', always: { target: 'retry' } },
    retry: {}
  }
  // Before, entering done could restart the work in retry.
  // Now, done completes its region.
  ```
- e42375a: Canceling a timer by event now clears the matching host timer in core and Effect. Previously, a partial event could remove the logical timer but leave the host waiting.
  
  ```ts
  // Cancel all after timers for this state.
  enq.cancel({ event: { type: 'xstate.after', stateId: 'm.waiting' } });
  ```
  
  An invocation timeout with a different session ID stays scheduled.
- 501e36c: After a JSON round trip, `eventSchema` now rejects internal events, including names that match an internal wildcard. Previously, public validation could accept them.
  
  ```ts
  // The machine declares change.* as internal.
  const saved = JSON.stringify(machineToJSON(machine));
  const restored = machineFromJSON(JSON.parse(saved));
  const result = await eventSchema(restored)['~standard'].validate({
    type: 'change.value'
  });
  // result.issues reports the internal event.
  ```
- 3849bb3: Observable actors now update their `context` when the observable emits `null`. Previously, the actor kept the last non-null value.
  
  ```ts
  const actor = createActor(createObservableLogic(() => of('user', null)));
  actor.start();
  
  actor.getSnapshot().context; // null (previously 'user')
  ```
  
  The same applies to `createStepLogic(...)` when `run` returns `{ context: null }`.
- 6b42523: When you restore an actor with the default clock, overdue timers now run in deadline order. Previously, a later deadline could run first if you scheduled it first.
  
  ```ts
  // Both deadlines have passed. The reminder was due before the expiry.
  const actor = restoreActor(machine, saved).start();
  // Before, the actor could expire before sending the reminder.
  // Now it handles the reminder first.
  ```
- 32b6f1b: Only declared state names count as targets. Previously, a name such as `toString` could match an inherited property and leave the actor in the wrong state. Restoring an undeclared state now reports `InvalidSnapshotError`.
  
  ```ts
  createMachine({
    initial: 'idle',
    states: { idle: { on: { GO: { target: 'toString' } } } }
  });
  // Before, GO left the actor idle.
  // Now machine creation fails because no state named toString exists.
  ```
- b8fb1a6: Exiting a state no longer stops another state's actor when it reuses an invocation ID. Stop the replacement before reentering a state that needs the same ID.
  
  ```ts
  const replacement = actor.getSnapshot().children.slot;
  actor.send({ type: 'leave' }); // Exit the original owner.
  // Previously this stopped the replacement. It now stays active.
  replacement.getSnapshot().status; // 'active'
  ```
- 9588df7: `waitFor` now waits for the full timeout even when it exceeds the native timer limit of about 24.8 days.
  
  ```ts
  await waitFor(actor, (snapshot) => snapshot.matches('approved'), {
    timeout: 30 * 24 * 60 * 60 * 1000
  });
  // Before, the timeout could fire immediately.
  // Now the actor has 30 days to reach approved.
  ```
- 4f9f643: `snapshot.can(event)` and `snapshot.check(event)` now give transition functions the `self`, `system` and `parent` that belong to the snapshot. Before, reading state from `self.getSnapshot()` could throw, and a transition that depends on `system.get(…)` or `parent` could be reported as not available:
  
  ```ts
  const machine = createMachine({
    initial: 'open',
    states: {
      open: {
        on: {
          approve: ({ self }) => {
            if (self.getSnapshot().matches('open')) {
              return { target: 'approved' };
            }
          }
        }
      },
      approved: {}
    }
  });
  
  createActor(machine).start().getSnapshot().can({ type: 'approve' });
  // true (before: "self.getSnapshot(...).matches is not a function")
  ```
- 39b8207: Saving an actor with an active `enq.listen`, `enq.subscribeTo` or `enq.ask` helper now reports E84. Previously, restoring the snapshot silently lost the helper. Stop the helper or wait for the request to finish before saving.
  
  ```ts
  // STOP_LISTENING calls enq.stop on the stored listener reference.
  actor.send({ type: 'STOP_LISTENING' });
  const saved = actor.getPersistedSnapshot();
  ```
- cc8492c: `invoke`, `spawn` and `enq.spawn` now reject the old `systemId` option. Previously, the child started without registering its name. Use `registryKey` to register it.
  
  ```ts
  // Before
  const oldOptions = { systemId: 'socket' };
  
  // After
  createMachine({
    invoke: { src: socket, registryKey: 'socket' }
  });
  ```
- 31674fb: The guide for error E48 now shows how to resume a stopped actor. Save the snapshot before stopping. Use `restoreActor` in place of the removed `snapshot` option.
  
  ```ts
  import { restoreActor } from 'xstate/persist';
  
  const saved = actor.getPersistedSnapshot();
  actor.stop();
  
  // Before: createActor(machine, { snapshot: saved })
  const resumed = restoreActor(machine, saved).start();
  ```
- 5053b8d: A parent can stop a child and start its replacement with the same registry key in one transition. Previously, the replacement could fail with a duplicate key error.
  
  ```js
  const restart = ({ children }, enq) => {
    enq.stop(children.worker);
    enq.spawn(workerLogic, { id: 'worker', registryKey: 'worker' });
  };
  ```
- b94c40d: A compound state that targets itself without `reenter: true` now passes `initial.input` to its initial state again. Before, the initial state was entered without input.
  
  ```ts
  form: {
    initial: { target: 'step', input: { id: 'a1' } },
    on: { RESET: { target: 'form' } },
    states: {
      step: { entry: ({ input }) => console.log(input.id) }
    }
  }
  ```
- df0ab0d: TypeScript no longer suggests `SimulatedClock.start()`. That method never existed at runtime. Use `increment` to advance the clock.
  
  ```ts
  const clock = new SimulatedClock();
  // Before, TypeScript accepted clock.start(1), which threw at runtime.
  clock.increment(1000); // Advance one second.
  ```
- 491a684: Parallel states keep each region's output until the last region finishes, including nested parallel regions.
  
  ```ts
  // The upload region finishes first with 'saved'. Validation finishes later.
  onDone: ({ event }) => {
    // Before, event.output.upload could be undefined.
    // Now, event.output.upload is 'saved'.
    return { target: 'ready' };
  }
  ```
  
  Graph traversal distinguishes snapshots with different region outputs. Existing Effect schemas preserve JSON region outputs.
  
  Imported SCXML parallel completion events leave `_event.data` undefined. Compound state completion still carries `<donedata>`.
- 5015f9e: Stopping an invoked actor or handling its failure now cancels its timeout, even if the invoking state stays active. Reusing the child ID no longer transfers that timeout to a replacement.
  
  When restoring an older snapshot, XState can apply the original timeout to a replacement with the same ID and source. If a function selects the source, XState does not rerun it during restore. A replacement with the same ID may then inherit the timeout even if its saved source differs.
  
  ```ts
  // Inside a transition, stop the original invocation and reuse its ID.
  enq.stop(children.worker);
  enq.spawn(workerLogic, { id: 'worker' });
  // The original timeout no longer fires for this replacement.
  ```
- e22c6fd: When a transition replaces a timer, the replacement keeps its own deadline. Previously, a retry could use the first timer's deadline and inspection could report the replacement twice.
  
  ```ts
  const machine = createMachine({
    on: {
      GO: (_, enq) => {
        enq.raise({ type: 'FIRST' }, { id: 'shared', delay: 100 });
        enq.raise({ type: 'SECOND' }, { id: 'shared', delay: 5000 });
      }
    }
  });
  // Only SECOND remains pending, with a delay of 5000 ms.
  ```
- 8434843: Paths generated from an event list now keep the types of the invoke completion, invoke error and delay events in that list. This applies to `getShortestPaths()`, `getSimplePaths()` and `getAdjacencyMap()`. `getPathsFromEvents()` now accepts these events too.
  
  ```ts
  const paths = getShortestPaths(machine, {
    events: [
      { type: 'SUBMIT', value: 1 },
      { type: 'xstate.done.actor', actorId: 'payment' }
    ]
  });
  
  for (const { event } of paths.at(-1)!.steps) {
    if (event.type === 'xstate.done.actor') {
      event.actorId; // string
    }
  }
  ```
- 320f015: When you declare `schemas.children`, TypeScript now checks child IDs and event types in `entry` and `exit`. Previously, it could accept a misspelled child ID.
  
  ```ts
  const worker = createCallbackLogic<{ type: 'ping' }>(() => {});
  createMachine({
    schemas: { children: { slot: types<ActorRefFrom<typeof worker>>() } },
    entry: ({ children }) => {
      // Before, TypeScript also accepted children.solt.
      children.slot?.send({ type: 'ping' });
    }
  });
  ```
- dd160c1: A generic machine can now update its context without changing states. Previously, TypeScript could report a missing target even when the event and context used the same type.
  
  ```ts
  function editor<T extends object>(data: T) {
    return setup({
      schemas: {
        context: types<{ data: T }>(),
        events: { replace: types<{ data: T }>() }
      }
    }).createMachine({
      context: { data },
      initial: 'editing',
      states: {
        editing: {
          on: {
            replace: ({ event }) => ({ context: { data: event.data } })
          }
        }
      }
    });
  }
  ```

## 6.0.0-beta.16

### Minor Changes

- 3cd9476: Added `type: 'fork'` and `type: 'join'` states.
  
  A fork enters several regions of a parallel state at chosen states. A join leaves the parallel state once every participating region is ready. Only transition objects can target a join, not functions.
  
  ```ts
  const machine = createMachine({
    initial: 'begin',
    states: {
      begin: {
        type: 'fork',
        target: ['checkout.payment.card', 'checkout.stock.checking']
      },
      checkout: {
        type: 'parallel',
        states: {
          payment: {
            initial: 'card',
            states: {
              card: { on: { PAID: { target: 'paid' } } },
              // Stays in `paid` and handles `REFUND` until stock is reserved
              paid: {
                on: { REFUND: { target: 'card' } },
                always: { target: '#ready' }
              }
            }
          },
          stock: {
            initial: 'checking',
            states: {
              // Leaves `checking` and waits at the join
              checking: { on: { RESERVED: { target: '#ready' } } }
            }
          }
        }
      },
      ready: { id: 'ready', type: 'join', target: 'shipping' },
      shipping: {}
    }
  });
  ```

## 6.0.0-beta.15

### Patch Changes

- fd62350: The `xstate test` CLI generates schema cases with `@statelyai/test`, the new name of `@xstate/test`. Projects that still install only `@xstate/test` keep working.
- 2d12c8f: `machineFromJSON()` now looks up guard, action, actor, delay and evaluator names by own key only. A name that only exists on `Object.prototype`, such as `toString` or `constructor`, now fails with the usual "Missing … source" error instead of being accepted:
  
  ```ts
  machineFromJSON({
    initial: 'idle',
    states: {
      idle: { on: { GO: { target: 'done', guard: { type: 'toString' } } } },
      done: {}
    }
  });
  // Error: Missing guard source "toString"
  // (before, the machine was created and GO went to 'done')
  ```
- c4deeef: A parallel state whose regions are atomic final states now completes only after every region has been entered, so region entry actions and outputs are reflected in the done event.
- 093100f: A transition whose domain narrows to an active atomic parallel region (such as a parallel state targeting one of its atomic regions without `reenter: true`) now conflicts with any transition in the same microstep that exits that region or targets it from another state (or with `reenter: true`). Previously, because such a transition has no active descendants to exit, it did not conflict with a descendant transition leaving the parallel state, so both ran and left the atomic region active without its parallel parent.
- 97e1fff: `waitFor(...)` and `toPromise(...)` now settle for an actor that was already stopped. Before, they waited forever (or until the `waitFor` timeout). `waitFor` rejects with "Actor terminated without satisfying predicate" and `toPromise` resolves with `undefined`, as they do when the actor stops while they wait. The same applies when an actor that never started is stopped. If the actor stopped with an error snapshot, both reject with that error.
  
  ```ts
  const actor = createActor(machine).start();
  actor.stop();
  
  await waitFor(actor, (snapshot) => snapshot.matches('ready'));
  // rejects: Actor terminated without satisfying predicate
  ```

## 6.0.0-beta.14

### Patch Changes

- f7ecaa3: The bundled docs add a guide to versioning machines and migrating persisted snapshots between versions, with either the machine's `migrate` option or `machineVersions()`:
  
  ```ts
  const checkoutVersions = machineVersions([checkoutV1, checkoutV2]);
  const snapshot = await checkoutVersions.migrateSnapshot(stored, {
    to: '2',
    migrations: {
      '1': (snapshot) => ({
        ...snapshot,
        value: snapshot.value === 'payment' ? 'paying' : 'cart',
        context: { quantity: snapshot.context.count, coupon: null }
      })
    }
  });
  ```
- 067f9c4: `matchesState()` and `snapshot.matches()` no longer match keys inherited from `Object.prototype`. Previously a compound state value matched any such name:
  
  ```ts
  matchesState('toString', { foo: 'bar' }); // was true, now false
  ```
  
  State values are now built with own properties, so a state named `__proto__` still matches correctly.

## 6.0.0-beta.13

### Minor Changes

- c157b36: Add `actor.ask(event)` for request and response. Declare a reply schema per event in `schemas.replies`. The event arrives with a `replyTo` token, which the machine answers with `enq.reply(...)`, right away or from a later transition after storing the token in `context`. Askable events can still be sent with plain `send(...)`; then `replyTo` is `undefined` and `enq.reply(...)` does nothing.
  
  ```ts
  const machine = createMachine({
    schemas: {
      events: { getTotal: z.object({ currency: z.string() }) },
      replies: { getTotal: z.object({ total: z.number() }) },
    },
    on: {
      getTotal: ({ event }, enq) => {
        enq.reply(event.replyTo, { total: 42 });
      },
    },
  });
  
  const { total } = await createActor(machine).start().ask({
    type: "getTotal",
    currency: "USD",
  });
  ```
  
  `actor.ask(...)` rejects with `EventRejectedError` when the actor would not accept the event, `ActorStoppedError` when it stops, finishes or fails first, `RequestDroppedError` when the actor processed the request but no actor holds its token anymore, `AskTimeoutError` after `timeout`, or the signal's reason on abort. With a validator, replies are checked against their schema.
  
  Machines can ask other actors with `enq.ask(ref, event, { reply, error, timeout })`. It maps the reply into an event for the asking machine.
  
  With a validator, a reply is also checked against the reply schema of the actor that was asked, so a reply from an actor the request was forwarded to is held to the same contract. The injected `replyTo` is not checked against strict event schemas. `enq.ask` works with actors from another actor system.

### Patch Changes

- fda13f0: Reduced bundle sizes for XState machines, SCXML imports, and Effect actors. Machine transitions that leave child actors unchanged allocate less memory.
- 155c0af: `setup().createMachine()` now types transition functions under an object's `to` property. Their arguments and returned context and targets follow the same rules as direct function transitions, so a function can carry a `description` without losing type checks. A wrapper's `matches` filter is typed against the event payload.
- 3d6f380: Choice transitions now typecheck the context their target requires. With `setup()` state schemas, returning a target whose state requires context the machine does not have yet is a type error until the choice returns that context, like any other transition:
  
  ```ts
  route: {
    choice: () => ({ target: 'done', context: { token: 'ok' } })
  }
  ```
- 6a71496: Fractions in ISO 8601 and compound shorthand durations now convert exactly.
  Each component is scaled on its digits and rounded once, instead of multiplying
  an already rounded fraction by its unit:
  
  ```ts
  after: { 'PT1.001S': { target: 'done' } }; // was 1000.9999999999999 ms, now 1001
  after: { '1.025m': { target: 'done' } }; // was 61499.99999999999 ms, now 61500
  ```
  
  `'1.001s'` already scheduled 1001 ms, so these spellings now agree with it.
  
  The plain seconds form is otherwise unchanged: it still truncates after three
  fractional digits, so `'1.0005s'` stays 1000 ms while `'PT1.0005S'` is 1000.5 ms.
- c157b36: Invoke `onDone`, `onError`, `onSnapshot`, `onRejection` and `onTimeout` callbacks, and state `onDone`, `onError` and `always` transitions, now type `input` as the state's input instead of `undefined`.
  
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
- 06fddee: Targeting an active parallel region by id without `reenter: true`, from inside the region or from its parallel state, now keeps the region active, as targeting the machine root does. Its descendants restart at its initial state, but its entry actions do not run again and its invoked actors keep running. Before, the region's entry ran again without its exit, and a region with an `invoke` failed with a duplicate child actor id error (E67). Set `reenter: true` to exit and reenter the region.
- 801fd71: Spawning many children in a single transition is faster. Each spawned child used to copy all of the children spawned before it, so spawning 1,000 children took more than twice as long as it does now.
- c787cba: Machines with many parallel regions now process events faster. Selecting the transitions to take does less work when many regions are active.

## 6.0.0-beta.12

### Minor Changes

- 54002ab: Rejections are now emitted events, and parents can react when a child actor rejects an event with `reject(...)`.
  
  - A machine emits the built-in `xstate.rejection` event (`{ event, rejections }`) each time it refuses an event. Observe it with `actor.on('xstate.rejection', ...)`, or map a child's rejections to a parent event with `enq.listen(child, 'xstate.rejection', mapper)`. `'*'` listeners do not receive it.
  - Pure `transition(...)` now returns the rejection as an emit effect (`{ kind: 'emit', type: 'xstate.rejection' }`), and `systemTransition(...)` delivers it to listeners and invoke `onRejection` like live actors do.
  - An invoke's `onRejection` transition receives an `xstate.rejection.actor` event with the child's `rejections` and the rejected `event`, typed from the child machine when `src` names a registered actor.
  
  ```ts
  invoke: {
    src: 'checkoutForm',
    id: 'form',
    onRejection: ({ context, event }) => ({
      context: {
        ...context,
        errors: event.rejections.flatMap((group) => group.reasons)
      }
    })
  }
  
  actor.on('xstate.rejection', ({ event, rejections }) => {
    console.log(`${event.type} was refused`, rejections);
  });
  ```
- 3473a5d: Report transition rejections after an event is sent. The new `onRejection` actor option is called when a transition rejects the event with `reject(...)`, including partially accepted events, with the same typed `{ source, reasons }` groups that `snapshot.check(event)` returns. The `@xstate.transition` inspection event has a new `rejections` field with the same groups (empty when nothing rejected the event).
  
  ```ts
  const actor = createActor(checkout, {
    onRejection: (event, rejections, snapshot) => {
      for (const { source, reasons } of rejections) {
        console.log(source, reasons.map((reason) => reason.type));
      }
    }
  });
  ```

### Patch Changes

- 0887b81: The development error for persisting an inline spawned actor now explains how to register its logic in `createMachine({ actors: { player: playerMachine } })` and spawn it through that registered source.

## 6.0.0-beta.11

### Patch Changes

- ee72c1b: `assertEvent(event, 'greet')` now narrows generic event parameters, including members whose `type` is a union of literals. When a pattern might match multiple template-literal event types, check the payload before reading a property specific to one member.
- 6cfa774: In `xstate/fsm`, a literal `always` transition with no target or with its own state as the target now throws a configuration error. Remove the transition or use an `always` function that returns `undefined` when it should stop.
  
  ```ts
  createFSM({
    context: { ready: false },
    initial: 'idle',
    states: {
      idle: {
        always: ({ context }) =>
          context.ready ? undefined : { context: { ready: true } }
      }
    }
  });
  ```
- fdcd5a6: `getPersistedSnapshot()` now keeps a child actor whose invoke id is `__proto__`, instead of dropping it from the persisted children. Restoring such a snapshot brings the child back as with any other id.

## 6.0.0-beta.10

### Patch Changes

- 54e6679: `machineFromJSON()` now keeps object keys named `__proto__` (for example in `context` or an `@xstate.assign` action) as own keys, instead of dropping them or using their value as the object's prototype.

## 6.0.0-beta.9

### Minor Changes

- 2d824e4: Add experimental machine invariants and transition postconditions. Declare named checks in `invariants` at the machine root and return `ensures` from a transition function to check its before and after snapshots.
  
  ```ts
  const machine = createMachine({
    context: { balance: 10 },
    invariants: {
      nonNegativeBalance: ({ snapshot }) => snapshot.context.balance >= 0
    },
    on: {
      debit: ({ context }) => ({
        context: { balance: context.balance - 1 },
        ensures: {
          debitsOne: ({ before, after }) =>
            after.context.balance === before.context.balance - 1
        }
      })
    }
  });
  ```

### Patch Changes

- bfbbc60: Preserve contextual return typing for `invoke.input` mappers when `invoke.src` is a registered actor logic value alongside `onDone`:
  
  ```ts
  const validate = createAsyncLogic({
    run: async ({ input }: { input: { type: 'VALIDATE'; id: string } }) => ({
      ok: input.id.length > 0
    })
  });
  
  const s = setup({ actors: { validate } });
  
  s.createMachine({
    initial: 'a',
    states: {
      a: {
        invoke: {
          src: validate,
          input: () => ({ type: 'VALIDATE', id: 'x' }),
          onDone: ({ event }) => ({ target: 'b' })
        }
      },
      b: {}
    }
  });
  ```
- f228a72: Reduced the minified and gzipped bundle size of `xstate` (a minimal `createMachine` + `createActor` bundle drops from `29.88 kB` to `27.80 kB` gzip with esbuild, and `28.77 kB` to `26.83 kB` gzip with terser) with no public API or behavior changes.

## 6.0.0-beta.8

### Minor Changes

- d3da571: `xstate/graph` exports `getTransitionEntrySet(transition)` and `getInitialStateNodes(stateNode)`. `getTransitionEntrySet()` returns the state nodes a transition enters, computed with the same rules XState uses when it takes the transition:
  
  ```ts
  import { getMicrosteps, initialTransition } from 'xstate';
  import { getTransitionEntrySet } from 'xstate/graph';
  
  const [snapshot] = initialTransition(machine);
  const [[, , [taken]]] = getMicrosteps(machine, snapshot, { type: 'SUBMIT' });
  
  getTransitionEntrySet(taken).map((stateNode) => stateNode.id);
  ```
  
  Resolved function transitions returned by `getMicrosteps()` now carry the `reenter` value the function returned.

### Patch Changes

- 79f5475: Report actor failures at most once. A late subscription with an `error` callback still receives the failure and can suppress a pending host report.
  
  When an actor has an `onUnhandledEvent` callback, use it to report unhandled events in place of the default development warning.
- fc8933c: Use minutes, hours, and compound duration strings in XState delays and timeouts, such as `'60m'`, `'0.5h'`, and `'1h10m10s'`. Configured delay names still take precedence, and ISO 8601 durations still work.
  
  The default actor clock now supports delays and timeouts beyond the native timer limit of about 24.8 days, with cancellation across intervals.
- 0a10826: Reduce TypeScript checking cost for machines that declare large state contracts with `setup({ states })`.
- 7c4a438: Reject `undefined` input at compile time when creating an actor whose logic requires input.
- fb6ae1e: Expand the v6 guides with runnable examples for context updates, cancellation, statecharts, and actor tests. Update the example project links and the Store links in the packaged documentation.

## 6.0.0-beta.7

### Patch Changes

- 733da5d: Run callback cleanup before starting its replacement when a `sendBack` event makes the parent reenter the invoking state. Preserve the order of outgoing events and completion notifications.
- bdd5b7c: Preserve a restored durable timer's absolute deadline when the host clock is behind the recorded scheduling time.
- 5adbadf: Fix `machineFromJSON` transitions using `@xstate.assign` so they preserve context updates from exit actions and other parallel regions.
- 36ae907: Partial wildcard descriptors now include the bare prefix event in their types, matching runtime behavior. `'feedback.*'` matches `feedback` as well as `feedback.good`, so `on: { 'feedback.*': ... }` handlers, `assertEvent(event, 'feedback.*')` and `ExtractEvent<TEvent, 'feedback.*'>` keep the `feedback` event.
  
  Accessing a payload that only `feedback.good` carries now requires narrowing `event.type` first.
- 022cf02: Targeting the machine root from a descendant resets its children and keeps the root active. The root's initial transition still supplies input to its children. Set `reenter: true` to exit and reenter the root explicitly. Targeting a history state uses its selected default without rerunning its parent's initial transition.

## 6.0.0-beta.6

### Minor Changes

- c67e53a: Add a `generate` option to `xstate test` to sample event payloads and one startup input from JSON Schemas embedded in a machine definition. Set a seed to reproduce sampling or supply explicit cases for individual event types.
  
  Effect Schema string generators honor Unicode code point bounds. Generators report an error when a refinement rejects 1,000 consecutive candidates.
- 7ff5654: Add `durable.inspect(observer)` to subscribe to inspection after creating a durable execution. Subscribing does not replay past actor announcements.
- fde9eff: Add typed transition rejections with `schemas.rejections`, `reject([...])`, and `snapshot.check(event)`. Checks return acceptance status and rejection reasons without executing effects. Parallel regions can partially accept an event. JSON definitions support guarded `reject` branches.
  
  ```ts
  on: {
    submit: ({ context, reject }) => {
      if (!context.email) {
        return reject([{ type: 'email.required' }]);
      }
      return { target: 'submitting' };
    }
  }
  ```
- 2df08f5: Enable `actor.simulate.childDone({ id, output })` with `createActor(machine, { simulate: true })`. Tests can finish an invoked child with a chosen output and still exercise child cleanup, the terminal snapshot, and the parent's `onDone` transition.
  
  Reject application sends of reserved lifecycle notifications. Host runtimes should pass co-located notifications through `deliverEvent` without cloning them and supply the current remote child as the source for verified remote notifications.

### Patch Changes

- 6b8dce9: Check that named action, guard, and actor overrides in `setup(...).createMachine(...)` satisfy their original setup types.
- 10b3679: In `setup()`, an invoke's `onSnapshot` callback now types `event.snapshot` from the registered actor when `src` is its name:
  
  ```ts
  const watchItems = createObservableLogic<string[], { topic: string }>({
    /* ... */
  });
  
  setup({ actors: { watchItems } }).createMachine({
    invoke: {
      src: 'watchItems',
      input: { topic: 'news' },
      onSnapshot: ({ event }) => {
        event.snapshot; // ObservableSnapshot<string[], { topic: string }>
      }
    }
  });
  ```
  
  Previously `event.snapshot` was `any`, while `onDone` and `onError` were already typed from the registered actor.

## 6.0.0-beta.5

### Patch Changes

- a82fa99: Select event transitions from each active leaf in parallel states, matching `always`. A shared ancestor transition can now run alongside a region transition for the same event if they exit no states in common. For example, the ancestor can exit the parallel state while a region runs a targetless handler. To restrict where an event handler is selected, define it in the regions that should handle it.
  
  Check active leaves in definition order for both event and `always` transitions. Changing the active leaf in a region no longer changes which region has priority when their transitions conflict.
- 8f2d4f0: Document when a completing machine captures its output. Context updates from completion exits appear in the completed snapshot's context after the output has been captured.
- a3354a9: Accept `route: true` in machine configs and let transition functions call `enq.raise({ type: 'xstate.route', to: '#id' })`.
  
  Keep inferred declarations compact when a machine defines multiple routes.
- 0cb0e9c: Breaking change in v6 beta. A transition between parallel regions now exits and reenters the common parallel state, matching SCXML. Untargeted regions restart at their initial states, entry and exit handlers run again, and invoked actors in exited states stop. To move only the receiving region, raise an event with `enq.raise(...)` and handle it inside that region.
- 3893cf0: Release the first snapshot in pure-transition lineages when only a later snapshot remains in use, while preserving lazy actor identity.
- 337d346: Reject seconds duration strings without a number, such as `s` and `.s`, instead of treating them as zero milliseconds. Async actors reject unparseable timeouts without starting work. Configured delays with those names still work, including zero-valued delays loaded from JSON or SCXML configuration.
- ef35593: Reject `waitFor` with a predicate's thrown value and release its timer, actor subscription, and abort listener instead of leaving the wait pending.

## 6.0.0-beta.4

### Patch Changes

- cfc1520: Ignore queued timer notifications from cancelled schedulings when a replacement reuses the same ID. Replacements wait for their own deadlines in native and Effect actors, including restored native timers. Preserve anonymous timer keys when named or built-in timers are also scheduled.
  
  Custom timer hosts must preserve the scheduling key's `occurrence` in the firing event. Exclude `occurrence` from logical replacement and cancellation lookup keys.
  
  Effect snapshot schemas must preserve the optional `nextTimerOccurrence` metadata.
- cfc1520: Check ancestor context refinements when a transition targets a descendant, including declared `#id` targets, target arrays, and sibling-relative targets inside a refined parent. Require a compatible context patch when the source does not satisfy those refinements.
  
  Preserve literal targets returned by choice functions so unknown static targets are TypeScript errors in `createMachine` and `setup().createMachine`. Computed `string` targets remain supported.
- c72a899: Fixed eventless (`always`) transition functions being called twice per microstep. The evaluation that selects the transition is now the one that is executed, as for event transitions, so a transition function that returns different results on repeated calls no longer follows a result other than the one it was selected with. This does not cover transition functions that call `enq.spawn`, `enq.listen`, or `enq.subscribeTo`: those are still evaluated again when applied, since the selection-time evaluation aborts before it can produce a result.
- bcd4510: Document timer persistence with tested examples for preserving deadlines, pausing while offline, and restarting delays. Clarify overdue timer delivery and custom clock limitations.
- f54b3e2: Fix `snapshot.can()` throwing when a transition calls `enq.spawn()` with a registered actor name.
- 3f5a26e: Preserve declared emitted-event names and payloads on machine callback `self` arguments, including context initialization and typed child input.
  
  ```ts
  const machine = setup({
    schemas: {
      emitted: { progress: types<{ percent: number }>() }
    }
  }).createMachine({
    entry: ({ self }) => {
      self.on('progress', (event) => {
        console.log(event.percent); // number
      });
      // @ts-expect-error Unknown emitted-event type.
      self.on('unknown', () => {});
    }
  });
  ```
- 8231fb3: Evaluate invoke input after applying the context patch returned by the invoking state's entry function. Invoke references remain available during entry for sends, listeners, and subscriptions. Failed entry or invoke input evaluation releases new actor ids and registry keys so the state can be retried.
  
  ```ts
  loading: {
    entry: () => ({ context: { consent: 'granted' } }),
    invoke: {
      src: loadUser,
      input: ({ context }) => ({ consent: context.consent }) // 'granted'
    }
  }
  ```

## 6.0.0-beta.3

### Minor Changes

- 417e5f4: Callback, event observable, listener, and subscription actors now process events they send to a parent in their own transitions. `createEffectEventStreamLogic` actors do the same. Inspection reports each outgoing event on the source transition, and subscribers receive a snapshot notification for that transition.
- 65afd99: Add eventless `always` transitions to `xstate/fsm`. Machines follow these transitions during initialization and after handled events until no eventless transition is enabled.
  
  ```ts
  import { createFSM } from 'xstate/fsm';
  
  const machine = createFSM({
    initial: 'checking',
    states: {
      checking: { always: { target: 'ready' } },
      ready: {}
    }
  });
  
  machine.initialState.value; // 'ready'
  ```
  
  Breaking beta change: `xstate/fsm` now requires object transition targets for `on` and `always`, matching the main XState API. Replace `on: { GO: 'ready' }` with `on: { GO: { target: 'ready' } }`. Keep `initial: 'idle'` unchanged. Transition functions must return an object or `undefined`.
  
  Run the `@xstate/codemod` `string-targets` transform to update inline FSM configurations. Review separately stored configurations and functions returning strings manually.

### Patch Changes

- 0eb9872: Fix delayed transitions and delayed raised events taking an enabled `always` transition before handling the delayed event. They now handle the delayed event first, then reevaluate eventless transitions, preserving v5 ordering. A delayed send also no longer reevaluates the sender's eventless transitions before delivering its event.
- 9eb940c: Fix targetless transitions with `reenter: true` unexpectedly running entry behavior. Transitions without a target now preserve the active states without running exit or entry behavior, while still applying context updates and transition effects.

## 6.0.0-beta.2

### Major Changes

- 3cbcc3f: Serialized output no longer uses field names that start with `$` or `_`. Stores such as Convex reject both prefixes, and MongoDB restricts `$`-prefixed field names, so persisted snapshots, `systemTransition` snapshots and effect descriptors could not be stored without rewriting them.
  
  | Before                    | After                    | Where                                                                                                      |
  | ------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------- |
  | `{ $actor: address, incarnation }` | `{ '@actor': address, incarnation }` | `SerializedActorRef`: persisted context, `systemTransition` snapshots, effect descriptors, `sendTo` targets, dead letters, `@xstate/effect` actor `toJSON()` |
  | `_nextTimerId`            | `nextTimerId`            | Persisted snapshots, `systemTransition` snapshots                                                          |
  | `_nextActorIds`           | `nextActorIds`           | Persisted snapshots, `systemTransition` snapshots                                                          |
  | `_stateInputs`            | `stateInputs`            | `systemTransition` snapshots (persisted snapshots already used `stateInputs`)                              |
  | `{ $error: name, message }` | `{ '@error': name, message }` | `systemTransition` snapshots, `@xstate/test` traces                                                        |
  | `{ $stateNode: id }`, `{ $systemMapper: key }` | `{ '@stateNode': id }`, `{ '@systemMapper': key }` | `systemTransition` snapshots                                                                        |
  
  ```ts
  // Before
  { $actor: 'order/worker', incarnation: 'a:1' }
  // After
  { '@actor': 'order/worker', incarnation: 'a:1' }
  ```
  
  `snapshot.toJSON()` no longer includes the private `_nextTimerId` and `_nextActorIds` counters.
  
  Snapshots written by `6.0.0-beta.1` with the old field names still restore: `restoreActor`, `restoreMachineSnapshot` and `systemTransition` read both shapes. New snapshots use only the new names. Schemas that validate persisted snapshots (for example with `machineVersions`) must use the new names.

### Minor Changes

- c558afa: `durable.checkpoint(snapshot)` returns a checkpoint that `restore()` accepts: the persisted snapshot, the next transition index, and the inbox of root-addressed events that settled `executeEffects` batches captured but `waitForEvent()` has not handed out. A child that completed in the last batch before a checkpoint now reaches its parent after restore, instead of leaving the parent waiting.
  
  ```ts
  await db.save(durable.checkpoint(state));
  
  const resumed = createDurable(machine, adapter);
  let [state, effects] = resumed.restore(await db.load());
  await resumed.executeEffects(effects);
  ```
  
  `restore()` still accepts a bare persisted snapshot.
  
  Long-running durable executions no longer slow down or retain earlier snapshot system views as transitions accumulate. Executions that start from the same snapshot keep separate runtimes, timers and listeners.

### Patch Changes

- c70dd85: fix: apply new context keys and signed-zero updates in `createFSM`, and preserve the snapshot for unchanged `NaN` values
- 975ba72: An inline invoke's `onDone.event.output` is now `unknown` with no registered
  actor sources. Use `s.createInvoke({ src, onDone })` or register the
  actor in `setup({ actors })` to get its exact output type.
  
  ```ts
  const s = setup({});
  const machine = s.createMachine({
    invoke: s.createInvoke({
      src: loadUser,
      onDone: ({ event }) => ({ context: { user: event.output } })
    })
  });
  ```
  
  A literal invoke ID now types its entry in `snapshot.children` from the invoked
  actor. An empty `schemas.events: {}` no longer erases the context and input
  types in a final state's output callback. Restoring a machine held in Vue
  reactive state now keeps its state value consistent after the next transition.
- 0ebc550: Transitions that read `self` or `system` no longer keep earlier snapshots alive.
- bbc8797: The error for a state key with an unescaped `.` now uses plain punctuation: `State key "foo.bar" contains ".". Nest the states or escape it as "foo\\.bar".`
- 757b605: `createFSM` ignores inherited state definitions when looking up outgoing transitions. Own state definitions, including state maps with a null prototype, continue to work.
- bcd3840: With an inspector attached, events that an actor sends outside a transition, such as a callback actor's `sendBack` or an observable's values relayed to its parent, are no longer held in memory until that actor's next transition. They are also no longer listed in the `sent[]` of that later `@xstate.transition` event. `sent[]` lists only the events the transition itself sent. The receiving actor's `@xstate.transition` still reports each event with its `sourceRef`.

## 6.0.0-beta.1

### Patch Changes

- 599ec3c: Unknown transition targets are now type errors in `setup().createMachine(...)`, not only in `createMachine(...)`. Targets returned from transition functions are also checked:
  
  ```ts
  setup({}).createMachine({
    initial: 'a',
    states: {
      a: {
        on: {
          // Type error: 'bb' is not a state
          GO: () => ({ target: 'bb' })
        }
      },
      b: {}
    }
  });
  ```
  
  Dynamic (non-literal) string targets are still accepted.

## 6.0.0-beta.0

### Minor Changes

- 81dd3dd: Restoring a persisted snapshot moved out of `createActor` into `restoreActor`, exported from the new `xstate/persist` entry point. `createActor` only starts fresh actors; passing `snapshot` throws with the replacement.
  
  ```ts
  // Before
  const actor = createActor(machine, { snapshot: persisted });
  
  // After
  import { restoreActor } from 'xstate/persist';
  
  const actor = restoreActor(machine, persisted);
  ```
  
  `restoreActor(logic, snapshot, options?)` works for any actor logic and accepts the `createActor` options except `input`. Pass `system` to restore into a system from `createSystem()`:
  
  ```ts
  const actor = restoreActor(machine, persisted, { system });
  ```
  
  Machine snapshots are validated and migrated, and invoked and spawned children are restored. A snapshot that cannot be restored produces an actor with an `'error'` snapshot. `machine.restoreSnapshot()` is removed.
  
  `machine.snapshotSchema` and `machine.eventSchema` are now functions:
  
  ```ts
  // Before
  await machine.snapshotSchema['~standard'].validate(value);
  await machine.eventSchema['~standard'].validate(input);
  
  // After
  import { eventSchema } from 'xstate';
  import { snapshotSchema } from 'xstate/persist';
  
  await snapshotSchema(machine)['~standard'].validate(value);
  await eventSchema(machine)['~standard'].validate(input);
  ```
  
  `machineVersions([...])` accepts machines and `{ id, version, snapshotSchema, eventSchema }` descriptors as before.
- 047cfb5: Leftover v5 configuration now throws in every build instead of only in development, so it cannot be silently ignored:
  
  - `createMachine(config, implementations)` and `setup(...).createMachine(config, implementations)` throw. Declare implementations in `setup({ ... })` or pass them to `machine.provide({ ... })`.
  - `services`, `activities` and `devTools` in a machine config throw. They previously only warned in development.
  - `createActor(...)` throws on an option it does not read. Removed options (`systemId`, `state`, `devTools`, `parent`, `deferEvents`, `execute`) throw with their replacement; any other unknown option throws with the list of supported options.
  
  ```ts
  createActor(machine, { systemId: 'payments' });
  // Error: The "systemId" actor option was renamed. Use "registryKey": createActor(logic, { registryKey }), and look the actor up with system.get(registryKey).
  ```
  
  `predictableActionArguments`, `preserveActionOrder` and `strict` change nothing in v6 and still only warn in development.
- 965c250: Macrosteps are unbounded by default, as in v5. `options.maxIterations` no longer defaults to `1000`, so a machine whose eventless transitions or raised events take more than 1000 microsteps for one event keeps running instead of erroring. In development builds, a macrostep that passes 1000 microsteps logs a warning once per machine. Set `maxIterations` to turn a runaway macrostep into an `InfiniteTransitionError`:
  
  ```ts
  const machine = createMachine({
    options: { maxIterations: 5000 },
    // ...
  });
  ```

### Patch Changes

- 6cf6982: XState v6 enters beta. No further breaking changes are planned for APIs tagged `@public`; any that are needed will be called out with a migration path. APIs tagged `@experimental` may still change.
- 308c52d: `self` in actions, transition functions, context factories, input mappers and delay functions is typed as a machine actor ref instead of `any` in its children and meta positions. Delay and `after` functions now receive the machine's emitted event type.
- a2e4161: Production builds report errors and diagnostics as short codes. Each message names the code, the values that identify the failing state, event, or actor, and a link to its entry in the error code reference:
  
  ```text
  XState error E1 ("services"). See https://github.com/statelyai/xstate/blob/next/docs/errors.md#e1
  ```
  
  Development messages are unchanged. Error classes and names are the same in both builds.
- 59fc7cd: `createMachine` throws when an `on` key is a v5 suffixed lifecycle event type such as `'xstate.done.actor.job'`, `'xstate.error.actor.job'`, `'xstate.done.state.form'` or `'xstate.after.1000.loading'`. v6 never sends these types, so the transition never fired. The error names the replacement:
  
  ```ts
  // Throws: Transition "xstate.done.actor.job" in state "loading" never fires ...
  on: { 'xstate.done.actor.job': { target: 'done' } }
  
  // Use the category type and select the child with `matches`
  on: { 'xstate.done.actor': { matches: { actorId: 'job' }, target: 'done' } }
  ```
  
  Wildcards such as `'xstate.done.actor.*'` and the `'xstate.snapshot.actor'` type are unaffected.

## 6.0.0-alpha.73

### Patch Changes

- 6ef5f1f: Async logic that resolves `null` now reports `null` as its output instead of `undefined`. Rejecting with `null` likewise reports `null` as the error.
  
  ```ts
  const logic = createAsyncLogic({ run: async () => null });
  // snapshot.output === null
  // parent receives { type: 'xstate.done.actor', output: null, ... }
  ```

## 6.0.0-alpha.72

### Patch Changes

- 129fd6b: Events sent by a child actor to a parent started with `createEffectActor` now retain their send order, including bursts from promise continuations.
  
  Durable hosts with a single FIFO mailbox can route all root events through their adapter:
  
  ```ts
  const durable = createDurable(machine, adapter, { captureRootEvents: false });
  ```

## 6.0.0-alpha.71

### Minor Changes

- 749955a: Observe emitted events from every actor in a system with `createSystem({ onEmitted })`. The callback receives the source actor and original event, including emissions from invoked and spawned children.
  
  ```ts
  const system = createSystem({
    onEmitted: ({ actorRef, event }) => {
      analytics.track(`${actorRef.id}.${event.type}`, event);
    }
  });
  
  const root = system.createActor(applicationMachine);
  root.start();
  ```
  
  Use `system.onEmitted(listener)` for a subscription you can remove with `.unsubscribe()`. Existing `actor.on(...)` handlers continue to observe only that actor's emissions.
- 2cac9ae: Keep model traversal paths distinct when state inputs or remembered history differ, and fix published declarations for consumers using exact optional properties with library checking enabled.
  
  Directed graphs now include static eventless transitions and report function-based destinations that cannot be extracted. The experimental `getMachineSerializationDiagnostics(machine)` helper identifies values that need runtime bindings or cannot be preserved by machine JSON, including omitted `undefined` object properties and array entries.
  
  Add JSON CLI commands for version-matched documentation, inspection, definition validation, effect-free simulation, bounded state assertions, counterexample replay, and structural diffs. Run `npx xstate docs --json` to find the installed agent guide and API stability manifest. The data-only CLI refuses code expressions and does not execute external effects or claim formal proofs.

### Patch Changes

- 2672ea8: Preserve the context of previously captured machine snapshots when entry functions return context patches.
- 29ead0b: Clarify how imported SCXML machines differ from native XState v6 machines, including transition domains, event matching, error handling, and the supported execution profile.
  
  Fix SCXML executable content ordering: all state exits finish before selected transition content runs, and all transition content finishes before state entry. Scripts can mutate declared arrays and plain objects while preserving previous snapshots.
- 0cd2e26: Reject malformed persisted state values, children, and timers consistently during snapshot parsing and restoration. Invalid snapshots now produce an `InvalidSnapshotError` instead of an incidental `TypeError` or plain `Error`.
  
  Report unhandled public `xstate.*` events through `onUnhandledEvent` and development warnings, including obsolete suffixed lifecycle names such as `xstate.done.actor.save`.
  
  Reject the removed `parent` option passed to `createActor` with migration guidance. Create child actors through `invoke`, `spawn`, or `enq.spawn`.

## 6.0.0-alpha.70

### Major Changes

- ceeebb0: `ActorRefFrom<T>` accepts actor logic only, and `ActorRefFromLogic<T>` is removed. Replace `ActorRefFromLogic<T>` with `ActorRefFrom<T>`. Pass the logic type instead of a promise, an actor ref, or a function returning logic:
  
  ```ts
  // Before
  type Ref = ActorRefFromLogic<typeof machine>;
  type AsyncRef = ActorRefFrom<Promise<User>>;
  
  // After
  type Ref = ActorRefFrom<typeof machine>;
  type AsyncRef = ActorRefFrom<typeof loadUser>;
  ```
  
  `ActorRefFrom<typeof machine>` refs return the fully typed machine snapshot from `getSnapshot()`, including `context`, `value` and `matches('#id')`.
- ceeebb0: State keys cannot contain an unescaped `.`, which separates path segments. Creating a machine with such a key throws `State key "foo.bar" contains "." — nest the states or escape it as "foo\\.bar".` To use a literal dot, write the key escaped. The escaped form is then the key everywhere: state values, implicit ids, `matches(...)`, targets and persisted snapshots. It never collides with a nested `foo` → `bar`.
  
  ```ts
  // Before
  states: { 'foo.bar': {} }, on: { GO: { target: 'foo\\.bar' } }
  
  // After
  states: { 'foo\\.bar': {} }, on: { GO: { target: 'foo\\.bar' } }
  // snapshot.value === 'foo\\.bar'
  ```
  
  Two implicit state ids can no longer coincide, and any duplicate state id now throws.
- 39d3b5c: `#` targets, `snapshot.matches('#…')` and `@xstate.stateIn` guards resolve by exact state id. The text after `#` is a state's whole id, either its explicit `id` or its implicit id (the path from the root, prefixed by the machine `id`). It is no longer split into an id followed by a relative path. Dots in explicit ids are matched as written, without escaping.
  
  ```ts
  // `wizard` has `id: 'flow'` in a machine with `id: 'shop'`
  
  // Before
  browsing: { on: { review: { target: '#flow.review' } } }
  
  // After: the target's full implicit id, or give it its own `id`
  browsing: { on: { review: { target: '#shop.wizard.review' } } }
  ```
  
  An unknown id throws when the machine is created. When the old id-plus-path form resolves, the error names the target's id:
  
  ```
  No state has id "flow.review". Use "#shop.wizard.review", or give that state an id.
  ```
  
  Typed `#` targets and `matches('#…')` accept only whole ids.
- ceeebb0: The root `xstate` entry no longer exports type-level helpers: `TODO`, `IsAny`, `IsNever`, `Equals`, `Cast`, `Compute`, `Prop`, `HomomorphicOmit`, `LowInfer`, `DoNotInfer`, `SingleOrArray`, `MaybeLazy` and `AnyFunction`. Define equivalents in your own code if you used them. `ConditionalRequired`, `IsNotNever` and `NonReducibleUnknown` remain exported because emitted declarations reference them, and are marked `@experimental`.
  
  `ActorOptions` no longer has the undocumented `parent` option. Create child actors with `invoke`, `spawn(...)` or `enq.spawn(...)`.
- ceeebb0: Implicit state and invoke ids no longer use the `(machine)` placeholder.
  
  - A state's implicit id is its path from the root joined by `.`, prefixed by the machine `id` when there is one: `shop.checkout.payment` for `id: 'shop'`, and `checkout.payment` without an id (previously `(machine).checkout.payment`).
  - `machine.id` and the root state's id are `''` for a machine without an `id`. `#` cannot reference that root; give the machine an `id` to target it as `#shop`.
  - An unnamed invoke's id is `<stateId>:<index>`: `loading:0`, `loading:1`, `shop.checkout:0`. A root invoke is `:0`, or `shop:0` with a machine id (previously `0.(machine).loading`). Anonymous spawned actors keep `x:<n>`, and generated spawn ids skip ids already held by an invoke.
  - An explicit state `id` that equals another state's id throws when the machine is created.
  - Error messages name `the machine` instead of `machine '(machine)'`.
  
  ```ts
  const machine = createMachine({
    initial: 'loading',
    states: { loading: { invoke: { src: fetchUser } } }
  });
  
  createActor(machine).getSnapshot().children; // { 'loading:0': ... }
  machine.getStateNodeById('#loading').id; // 'loading'
  ```
  
  Persisted snapshots that reference `(machine).…` state ids or `0.(machine).…` child ids do not restore; migrate them with `machineVersions`.
- ceeebb0: Children invoked with inline logic no longer get a synthetic source name (`xstate.invoke.<index>.<stateId>`). Their persisted entries omit `src`, and restoring resolves them through the invoke definition with the same id among the restored active states. Restoring fails with a descriptive error when no active state, or more than one, invokes that id. Children invoked with a registered name (`src: 'fetchUser'`) keep persisting that key, and remote children still require one.
  
  ```ts
  const machine = createMachine({
    id: 'shop',
    initial: 'loading',
    states: {
      loading: { invoke: { id: 'fetch', src: fetchUser } }
    }
  });
  
  createActor(machine).start().getPersistedSnapshot().children.fetch;
  // { address: 'shop/fetch', snapshot: {...} }, with no `src`
  ```
  
  Snapshots persisted by earlier alphas that carry `src: 'xstate.invoke.…'` no longer restore; remove that `src` or migrate them with `machineVersions`.
- ceeebb0: Bare string transition values throw when the machine is created, in every build. This matches the types and `machineFromJSON`, which already rejected them. It covers `on`, `after`, `always`, `onDone`, `onError`, `onTimeout`, and invoke `onDone`/`onError`/`onSnapshot`/`onTimeout`. `initial` stays a string key, and `xstate/fsm` still accepts string targets.
  
  ```ts
  // Throws: Transition for "GO" in state "idle" is the string "next". Use { target: 'next' }.
  on: { GO: 'next' }
  
  // Use
  on: { GO: { target: 'next' } }
  ```
  
  `xstate-codemod migrate` (the `string-targets` transform) rewrites these.
- ceeebb0: `invoke` requires `input` when the invoked actor logic requires input, matching `createActor(logic, { input })` and `enq.spawn(logic, { input })`. This applies to logic values, registered source names and `src` functions, in `createMachine`, `setup(...).createMachine` and `setup(...).createStateConfig`. Logic whose input type accepts `undefined` (no `schemas.input`, or an optional input schema) can still omit it.
  
  ```ts
  const child = createMachine({
    schemas: { input: z.object({ userId: z.string() }) }
  });
  
  createMachine({
    // Type error: This actor logic requires input. Add an `input` to this invoke.
    invoke: { src: child }
  });
  
  createMachine({
    invoke: { src: child, input: ({ context }) => ({ userId: context.userId }) }
  });
  ```
  
  `enq.spawn(logic)` without required input now reports `Expected 2 arguments` instead of a mismatch against the source-name overload.
- ceeebb0: A machine that declares `version` must also declare `id`, because persisted snapshots record the machine as `{ id, version }`. `createMachine`, `setup(...).createMachine` and `MachineJSON` report a missing `id` as a type error, and creating such a machine throws `Machine with version '2' must declare an id.` Machines without a `version` keep `id` optional.
  
  ```ts
  // Before
  createMachine({ version: '2', initial: 'idle', states: { idle: {} } });
  
  // After
  createMachine({
    id: 'order',
    version: '2',
    initial: 'idle',
    states: { idle: {} }
  });
  ```

### Patch Changes

- ceeebb0: `#` transition targets type-check against implicit state ids as well as explicit ones: `target: '#checkout.payment'`, or `'#shop.checkout.payment'` for a machine with `id: 'shop'`. Unknown ids are still type errors. At runtime, a `#` target can name a whole implicit id below a state with an explicit id, such as `'#wizard.step'` when `wizard` has `id: 'flow'`.
- ceeebb0: `enq.spawn(...)` returns an inert actor ref while a transition is only evaluated, such as by `snapshot.can(event)` or when resolving conflicting transitions in parallel states. The ref has the `id` (and, when the parent is known, the `address`) the real spawn would get, an `undefined` `sessionId`, a stable `getSnapshot()`, a no-op `send()`, and `toJSON()` returning `{ $actor: address }`. Previously it was a bare `{ id }` object.
- ceeebb0: `createActor(machine, { snapshot })` reports a persisted snapshot that cannot represent a state as an `'error'` snapshot with an `InvalidSnapshotError`, instead of starting an unusable actor. This covers snapshots that are not objects, have no `value` or an invalid one (not a state name or an object of state values, or several active children of a non-parallel state), and values naming states the machine does not have. Unknown fields are still ignored.
  
  ```ts
  import { createActor, InvalidSnapshotError } from 'xstate';
  
  const actor = createActor(machine, { snapshot: stored });
  const snapshot = actor.getSnapshot();
  if (snapshot.status === 'error' && snapshot.error instanceof InvalidSnapshotError) {
    // fall back to a fresh actor
  }
  ```
- 73b2edf: Fix several v6 alpha transition, typing, and inspection issues:
  
  - Preserve enqueued effects when transition functions wrap `enq` calls in `try/catch`, and avoid reevaluating ordinary effect-only transitions during selection.
  - Preserve declared schema context types in callbacks and snapshots, and reject patches containing only undeclared keys.
  - Infer invoke input mapper arguments when the registered actor accepts `unknown` or `any` input.
  - Report the sender of the event being processed in transition inspection events, even when more events are queued during processing.
  - Report inspection observer exceptions without interrupting actor processing or other inspection observers.
  - Include the source state, event, and original `cause` when graph transition evaluation fails. Supply representative payloads through the graph traversal `events` option when transition functions require them.
- 05f1e0f: Ship version-matched XState v6 documentation with the xstate package. Start with README.md or docs/index.md after installation for v6 examples and migration guidance.
- 8773a22: Require payload samples for known event types with required fields in `getShortestPaths`, `getSimplePaths`, and `getAdjacencyMap`. Use an `events` map to explore multiple payloads while retaining default payload-free events, invoke completions, errors, and delays:
  
  ```ts
  getShortestPaths(machine, {
    events: {
      'item.add': [{ item: { qty: 1 } }, { item: { qty: 0 } }]
    }
  });
  ```
  
  Each map entry also accepts a snapshot callback returning nonempty payload cases. Event arrays and callbacks returning events still replace defaults, but their types must cover every required payload event. Fixed-sequence replay with `getPathsFromEvents` requires only the supplied events. Coverage remains sample-based.
  
  Unconfigured wildcard descriptors retain their default samples alongside concrete event cases. Use an event array to restrict traversal to supplied concrete events.

## 6.0.0-alpha.69

### Patch Changes

- aaa891a: `createAsyncLogic` no longer rejects a `run` that returns a literal matching `schemas.output`. Previously a parameterless `run` widened `{ kind: 'a' }` to `{ kind: string }`, so the call failed with "not assignable to type 'never'", including inside `machine.provide({ actors })`. A `run` that does not match `schemas.output` now reports the output mismatch.
  
  ```ts
  type Outcome = { kind: 'a' } | { kind: 'b'; n: number };
  
  const load = createAsyncLogic({
    schemas: { input: types<{ id: string }>(), output: types<Outcome>() },
    run: async () => ({ kind: 'a' }) // OK, output is `Outcome`
  });
  ```
  
  A parameterless `run` now keeps literal return types whenever `schemas` is provided, including input-only and error-only schemas. Without `schemas`, outputs still widen (`{ ok: true }` is `{ ok: boolean }`).

## 6.0.0-alpha.68

### Major Changes

- d2c518b: Public names are consistent before the beta. The old names are not kept as aliases.
  
  | Before                                                       | After                                                    |
  | ------------------------------------------------------------ | -------------------------------------------------------- |
  | `serializeMachine(machine)`                                  | `machineToJSON(machine)` (returns `MachineJSON`)         |
  | `createMachineFromConfig(json, sources)`                     | `machineFromJSON(json, sources)`                         |
  | `createLogic`                                                | `createStepLogic`                                        |
  | `LogicActorLogic`, `LogicActorRef`, `LogicSnapshot`          | `StepActorLogic`, `StepActorRef`, `StepSnapshot`         |
  | `LogicConfig`, `LogicArgs`, `LogicEnqueue`, `LogicFunction`  | `StepLogicConfig`, `StepLogicArgs`, `StepLogicEnqueue`, `StepLogicFunction` |
  | `LogicPatch`, `LogicEffectState`                             | `StepPatch`, `StepEffectState`                           |
  | `LogicEffect`                                                | `ExecutableEffect`                                       |
  | `EffectDescriptor`, `getEffectDescriptor`                    | `ExecutableEffectDescriptor`, `describeExecutableEffect` |
  | `checkStateIn(snapshot, value)`                              | `snapshot.matches(value)`                                |
  | state node `contextSchema`                                   | state node `schemas: { context }`                        |
  | `StrictSetupStateTargetsFlag`, `StrictSetupStateTargetsMarker` | `StrictSetupStateTargetsMarker`, `StrictSetupStateMarkers` |
  
  `machineConfigToJSON(config)` is unchanged and now returns `MachineJSON`.
  
  Removed exports: `listenerLogic`, `subscriptionLogic` (use `createListenerLogic()`/`createSubscriptionLogic()`), `__unsafe_getAllOwnEventDescriptors` (use `getAllOwnEvents` from `xstate/graph`), `toObserver`, `pathToStateValue`, `SpecialTargets`, and the `devTools` actor option type.
  
  The `report-removed-apis` codemod reports `toObserver`, `pathToStateValue` and `SpecialTargets`, and its `stateIn` hint suggests `snapshot.matches(...)`.
  
  ```diff
  - import { createLogic, serializeMachine } from 'xstate';
  + import { createStepLogic, machineToJSON } from 'xstate';
  ```
- d2c518b: Built-in event and effect type strings follow one rule: events delivered to logic use the `xstate.` prefix, and effect types use the `@xstate.` prefix. Inspection records (`@xstate.actor`, `@xstate.transition`) are unchanged.
  
  | Before                               | After                    | Kind   |
  | ------------------------------------ | ------------------------ | ------ |
  | `@xstate.init`                       | `xstate.init`            | event  |
  | `@xstate.stop` (sent to a stopping actor) | `xstate.stop`       | event  |
  | `xstate.timeout`                     | `xstate.timeout.state`   | event  |
  | `xstate.system.cancelEffect`         | `@xstate.cancelEffect`   | effect |
  | `xstate.logic.cleanup`               | `@xstate.cleanup`        | effect |
  | `xstate.logic.effect`                | `@xstate.effect`         | effect |
  | `xstate.log` (system effect)         | `@xstate.log`            | effect |
  
  Built-in guard types in `MachineJSON` are source keys, not events, so they use the `@xstate.` prefix:
  
  | Before           | After             |
  | ---------------- | ----------------- |
  | `xstate.not`     | `@xstate.not`     |
  | `xstate.stateIn` | `@xstate.stateIn` |
  
  In development, action, guard, actor and delay source names that start with `xstate.` or `@xstate.` throw. `machineFromJSON` also rejects JSON-defined `actions`, `guards` and `delays` with those names.
  
  The stop-child effect stays `@xstate.stop`. Helper actors created by `enq.listen()` and `enq.subscribeTo()` use the `@xstate.listener` and `@xstate.subscription` source keys, so their ids look like `@xstate.listener:0`. In development, spawned sources whose id starts with `xstate.` or `@xstate.` throw.
  
  Suffixed lifecycle event types are no longer matched. Key transitions by the category type and select the payload with `matches`:
  
  ```diff
    on: {
  -   'xstate.done.actor.job': { target: 'complete' }
  +   'xstate.done.actor': { matches: { actorId: 'job' }, target: 'complete' }
    }
  ```
  
  This applies to `xstate.done.actor.<id>`, `xstate.error.actor.<id>`, `xstate.snapshot.<id>` (now `xstate.snapshot.actor`), `xstate.done.state.<id>`, `xstate.after.<delay>.<id>`, `xstate.timeout.<id>` and `xstate.timeout.actor.<id>`, both as transition keys and as sent event types.
- d2c518b: Serialized actor identity uses one shape everywhere: `{ $actor: address }`, with an optional string `incarnation`.
  
  | Where                                          | Before                                          | After                                  |
  | ---------------------------------------------- | ----------------------------------------------- | -------------------------------------- |
  | `actor.toJSON()`, `SerializedActorRef`         | `{ xstate$type: 'actorRef', id, address, src }` | `{ $actor: address }`                  |
  | Actor refs in persisted `context`              | `{ xstate$type: 'actorRef', id, address? }`     | `{ $actor: address }`                  |
  | Effect descriptor `source`/`actor`/`target`    | address string (+ `incarnation` on `sendTo`)    | `{ $actor: address, incarnation? }`    |
  | System snapshot `incarnation`                  | `number`                                        | `string`                               |
  | `SystemActorState.logic`                       | `logic`                                         | `src`                                  |
  | System dead-letter effect `kind`               | `'deadLetter'`                                  | `'builtin'` (type `@xstate.deadLetter`) |
  | Persisted timer start                          | `startedAt`                                     | `scheduledAt`                          |
  | Persisted snapshot top-level `version`         | mirror of `machine.version`                     | removed; use `machine.version`         |
  
  The old shapes are not read on restore. Convert or discard snapshots persisted with `xstate$type` actor refs or `startedAt` timers before restoring them.
- d2c518b: Pending timers are a list, and no generated timer ids exist.
  
  | Where | Before | After |
  | --- | --- | --- |
  | `snapshot.timers` (in memory and persisted) | record keyed by id | list in scheduling order |
  | `after`, state `timeout`, invoke `timeout` timers | generated `id` (`xstate.after.<delay>.<stateId>`, `xstate.timeout.state.<stateId>`, …) | no `id`; identified by their event |
  | delayed raise/send without an `id` | generated `xstate.timer.auto.<n>` | `seq` (the actor's sequence number) |
  | `ActorSystemRuntime.scheduleTimer` / `cancelTimer` | `(source, id, delay)` / `(source, id)` | `(source, timer, delay)` / `(source, timer)` with a `TimerKey` |
  | timer firing input | `{ type: 'xstate.timer', id }` | `{ type: 'xstate.timer', ...timer }` |
  | `@xstate.cancel` effect and descriptor | `id` | the cancelled `TimerKey` fields (`id`, `seq` or `event`) |
  | system snapshot `timers` | record; `SystemTimer.id` | list; `SystemTimer.event` is the firing input; select by `occurrence` |
  
  A `TimerKey` is `{ id }`, `{ seq }` or, for a built-in timer, `{ event }` with the event identity (`{ type, stateId, delay }` for `xstate.after`, `{ type, stateId }` for `xstate.timeout.state`, `{ type, actorId }` for `xstate.timeout.actor`). Durable hosts key timers by `source.address` plus the key.
  
  `enq.cancel(...)` also accepts a `TimerKey`, which cancels a built-in timer:
  
  ```ts
  enq.cancel({
    event: { type: 'xstate.after', stateId: 'machine.waiting', delay: 1000 }
  });
  ```
  
  Snapshots persisted with the old `timers` record are not read on restore.

### Minor Changes

- d2c518b: `snapshot.matches('#id')` is true while the state node with that `id` is active. This replaces the removed `checkStateIn(snapshot, '#id')`.
  
  ```ts
  const machine = createMachine({
    initial: 'editing',
    states: {
      editing: {
        initial: 'draft',
        states: { draft: { id: 'draft' }, review: {} }
      },
      done: {}
    }
  });
  
  const snapshot = createActor(machine).start().getSnapshot();
  snapshot.matches('#draft'); // true
  snapshot.matches('#nope'); // type error: not a state id of this machine
  ```
  
  When the machine's state ids are statically known, only those ids are accepted. Unlike state-value checks, an `#id` check does not narrow `context`. The `@xstate.stateIn` JSON guard uses the same check.

### Patch Changes

- 37b3c73: The persisted snapshot JSON schema now accepts unknown fields on the envelope, on `children` entries and on `timers` entries. Readers should ignore fields they don't recognize; future 6.x releases may add optional fields.
- b8edbab: `enq.sendTo(...)` accepts a serialized actor ref — the `{ $actor: address }` value an actor ref becomes after `JSON.stringify`, e.g. a `replyTo` in an event payload after persistence or a remote hop. The event is delivered to whichever actor is live at that address when the send executes (for a delayed send, when its timer fires), or reported as a `'missingTarget'` dead letter (via `onRejectedEvent`) when no live actor has it. Previously this threw a `TypeError` and the event was lost. Serialized refs held in `context` also keep their address across persistence and restore. Use the new `SerializedActorRef` type to type such fields.
  
  ```ts
  const server = createMachine({
    schemas: {
      events: {
        ping: types<{ replyTo: SerializedActorRef; requestId: string }>()
      }
    },
    on: {
      ping: ({ event }, enq) => {
        enq.sendTo(event.replyTo, { type: 'pong', requestId: event.requestId });
      }
    }
  });
  ```
  
  Actor refs stored in context now persist with their address, so a ref to an actor that isn't a child (such as a stored `replyTo`) still routes after restore.
  
  A pending delayed send to a serialized ref persists with that ref as its timer target and resolves it by address after restore.
  
  A serialized ref that carries an `incarnation` reaches only that incarnation: if a different actor is live at the address when the send executes, the event is reported as a `'missingTarget'` dead letter.
- 5d7dfb3: `snapshot.matches(...)` accepts a state value whose leaves are not literals, such as `{ checkout: string }`, as it accepts `string` and `StateValue`. Values are checked per position: a non-literal leaf is accepted at its own position, and every literal key and child beside it must still name a state, so `{ nope: 'payment', checkout: step }` is rejected.

## 6.0.0-alpha.67

### Major Changes

- 1a5349a: The executable action object types are renamed to executable effect types, matching the `[snapshot, effects]` tuple that transitions return:
  
  | Before                                     | After                                       |
  | ------------------------------------------ | ------------------------------------------- |
  | `ExecutableActionObject`                   | `ExecutableEffect`                          |
  | `ExecutableActionObjectFromLogic`          | `ExecutableEffectFrom`                      |
  | `BaseExecutableActionObject`               | `BaseExecutableEffect`                      |
  | `CustomExecutableActionObject`             | `CustomExecutableEffect`                    |
  | `BuiltInExecutableActionObject`            | `BuiltInExecutableEffect`                   |
  | `<Kind>ExecutableActionObject`             | `<Kind>ExecutableEffect`                    |
  | `SpecialExecutableAction`                  | `SpecialExecutableEffect`                   |
  | `ToExecutableAction`                       | `ToExecutableEffect`                        |
  | `isBuiltInExecutableAction`                | `isBuiltInExecutableEffect`                 |
  
  `<Kind>` is `Start`, `Spawn`, `Raise`, `SendTo`, `Emit`, `Cancel`, `Stop`, `Terminate`, or `DeadLetter`. The old names are not kept as aliases.
  
  The `rename-imports` codemod renames the v5 `ExecutableActionObject`, `ExecutableActionsFrom`, `ExecutableSpawnAction`, `SpecialExecutableAction`, and `ToExecutableAction` imports to their new names. The other names, including `isBuiltInExecutableAction`, only existed in v6 alphas; rename them by hand.
  
  ```diff
  - import { isBuiltInExecutableAction, type ExecutableActionObject } from 'xstate';
  + import { isBuiltInExecutableEffect, type ExecutableEffect } from 'xstate';
  ```

### Minor Changes

- 77de73c: In development builds, machine snapshot context is now deep-frozen, so accidental in-place mutation throws a `TypeError` instead of silently corrupting state. Production builds do not freeze context.
  
  ```ts
  const actor = createActor(
    createMachine({ context: { count: 0, items: [] as string[] } })
  ).start();
  
  actor.getSnapshot().context.count = 1; // TypeError (development only)
  actor.getSnapshot().context.items.push('a'); // TypeError (development only)
  ```
  
  Only plain objects and arrays are frozen, including objects you put into context. Actor refs, class instances, `Map`, `Set` and `Date` are left as is. Update context by returning a new `context` from a transition instead of mutating it.

### Patch Changes

- 441f235: Document transition functions, their type-narrowing benefits, and the current limits of graph analysis.
- 57610d5: State inputs are removed when their state exits. `snapshot.getInputs()` and persisted snapshots only include inputs for active states.

## 6.0.0-alpha.66

### Patch Changes

- d175de9: Fix declaration generation for exported `machine.provide({ actions })` variants and `createStateConfig()` fragments with invoke input mappers.
  
  Entry and exit functions now receive a working `enq` regardless of their parameter count, including default/rest parameters and forwarding wrappers. Returned context and child patches are applied consistently. Functions that enqueue no effects no longer add placeholder effects to pure transition results.
  
  ```ts
  import { createMachine } from 'xstate';
  
  const machine = createMachine({
    initial: 'loading',
    states: {
      loading: {
        entry: (...[, enq]) => enq.raise({ type: 'ready' }),
        on: { ready: { target: 'ready' } }
      },
      ready: {}
    }
  });
  ```
- 32487c8: Fix nested and parallel state value inference for machines declaring `setup({ states })` when `exactOptionalPropertyTypes` is enabled. Both forms of `snapshot.matches(...)` now accept valid nested states:
  
  ```ts
  snapshot.matches({ b: 'x' });
  snapshot.matches('b.x');
  ```

## 6.0.0-alpha.65

### Minor Changes

- 7bb5f0c: Change `machine.eventSchema` to validate complete public input events. It now rejects declared internal events and reserved runtime events, while allowing explicitly configured `xstate.route` destinations.
  
  ```ts
  const result = await machine.eventSchema['~standard'].validate(input);
  if (!result.issues) {
    actor.send(result.value);
  }
  ```
  
  This changes the previous alpha schema contract. Use actual machines with `machineVersions().adaptEvents()` to keep validating complete internal/runtime histories. Historical descriptors should provide their own complete history schema. `actor.send()` remains unchanged for trusted runtime delivery and replay. Payload validation requires runtime schemas; `types<T>()` supplies types only.

### Patch Changes

- dd5eb47: `createMachine()` without `schemas.context` now infers the context type from the return value of a `context` function, as it already did from a context object:
  
  - With TypeScript 5.9 and 6.0, the context type was the function itself, so reading `snapshot.context.count` was a type error.
  - Actor refs created with the function's `spawn` were typed `any`. They now have the type of the spawned logic.
  - Next to an `invoke` whose `src` is an unregistered machine, the call failed with TS2769 ("… is not assignable to type 'never'") against the published declarations.
  
  ```ts
  const machine = createMachine({
    actors: { connection },
    context: ({ spawn, actors }) => ({
      count: 0,
      connection: spawn(actors.connection, { id: 'connection' })
    })
  });
  
  const { context } = createActor(machine).getSnapshot();
  context.count; // number
  context.connection; // ActorRefFromLogic<typeof connection>, was `any`
  ```
- dd5eb47: Development builds now warn when a function passed to `enq(...)` returns `{ context }` or `{ children }`. Enqueued functions run as effects after the transition, so that value has always been ignored, and nothing said so. To update context from a named action, call it directly in the transition, entry or exit function and return its result:
  
  ```ts
  const formSetup = setup({
    schemas: { events: { pick: z.object({ country: z.string() }) } },
    actions: {
      applyDefaults: (country: string) => ({
        context: { currency: country === 'FR' ? 'EUR' : 'USD' }
      })
    }
  });
  
  // Applied: the transition function returns the patch
  pick: ({ actions, event }) => actions.applyDefaults(event.country);
  
  // Ignored, and now reported in development
  pick: ({ actions, event }, enq) => {
    enq(actions.applyDefaults, event.country);
  };
  ```
- dd5eb47: Enqueueing a value that is not a function, such as a named action that has no implementation, now enqueues nothing, and development builds log a warning. Before, it showed up as an event without a `type`: `actor.on('*')` listeners received it, inspection listed it as an action, and pure `transition()` returned it as an `emit` effect. A validated machine that declares `schemas.emitted` errored with "Unknown emitted event".
  
  ```ts
  const machine = setup({
    schemas: { actions: { track: { params: z.object({ key: z.string() }) } } }
  }).createMachine({
    on: {
      // `actions.track` is undefined until an implementation is provided
      submit: ({ actions }, enq) => {
        enq(actions.track, { key: 'submit' });
      }
    }
  });
  ```
- dd5eb47: Entry and exit functions now behave the same in more cases, whatever the number of parameters they declare:
  
  - An entry or exit function declared with one parameter receives `guards` and `delays`, as one declared with `(args, enq)` already did. Calling a named guard from it no longer throws.
  - When the machine reaches its top-level final state, the exit functions of the states still active run. The `context` returned by one declared with `(args, enq)` is now applied, as it already was for other exit functions.
  - An exit function declared with `(args, enq)` receives the current `children`, without the invoked children of the states exited before it.
  - Only entry and exit functions declared with exactly two parameters get a working `enq`. Development builds now warn when any other entry or exit function calls `enq`, because the call is ignored. This catches wrappers that forward `(...args)` and an `enq` parameter with a default value.
- dd5eb47: Children spawned or stopped by an entry function are no longer undone when a later state with an `invoke` is entered in the same microstep, such as the entered state's initial child. Before, a child spawned with `enq.spawn(...)` was dropped from `snapshot.children`, so `enq.sendTo(...)` dead-lettered events to it and stopping the parent left it running, and a child stopped with `enq.stop(...)` came back. The entry functions of states entered later in the microstep also receive the current `children`.
- dd5eb47: `machine.provide({ actions })` now checks a replacement action's result, not only its parameters. When the declared action returns a result, such as a context patch that a transition returns, the replacement must return a compatible one. Before, a replacement that returned a mistyped patch, another value or nothing at all compiled, and the transition applied whatever it returned. An action declared to return nothing can still be replaced by one that returns any value, such as an Effect. A replacement is checked against the declared action, not against an earlier replacement.
  
  ```ts
  const machine = setup({
    schemas: { events: { pick: z.object({ country: z.string() }) } },
    actions: {
      applyDefaults: (country: string) => ({
        context: { currency: country === 'FR' ? 'EUR' : 'USD' }
      })
    }
  }).createMachine({
    context: { currency: 'USD' },
    on: { pick: ({ actions, event }) => actions.applyDefaults(event.country) }
  });
  
  machine.provide({
    // now a type error: `applyDefaults` returns a context patch
    actions: { applyDefaults: () => {} }
  });
  ```
- dd5eb47: `transition(machine, snapshot, event)` and `getMicrosteps(...)` no longer process events on a `done`, `error` or `stopped` snapshot. Every event is unhandled there, as it is for an actor with that status: the same snapshot comes back with no effects. Before, the machine's transitions still ran, so a done snapshot could leave its final state while keeping `status: 'done'`, an error snapshot could become `done`, and a stopped snapshot could emit `@xstate.terminate`.
- dd5eb47: Reduce unnecessary typechecking work for validated setups with many invoke sites and registered actors when internal events are absent.
- dd5eb47: Return false from `snapshot.can()` on terminal snapshots without evaluating transitions. Active snapshot dry runs still propagate evaluation errors; document that they do not execute state error recovery. Narrow known reserved machine-event handlers to their actual payloads and reject misspelled or unknown reserved prefixes when event schemas close the union.
- dd5eb47: Export `getAllOwnEvents()` from `xstate/graph` so custom traversal events can retain invoke and delay events. Accept synthesized internal events in traversal options. Omit unknown function targets from static directed graphs and expose resolved targets in microstep inspection. Validate event schemas that explicitly declare their `type` discriminator.
- dd5eb47: Make JSON machine loading reject unknown structural keys, string transitions, invalid initial states, unresolved nested guards, and cyclic guard definitions. Apply action lists sequentially, evaluate nested output expressions, and report precise evaluator paths. Restore runtime sources and support runtime schemas plus a validator when reviving machines. Copy loaded and serialized definitions so callers cannot mutate the machine. Accept payloads on raised JSON events.
- dd5eb47: Evaluate applied transition context and input mappers once. Clean up async actor timeouts when `run()` throws synchronously. Report unsuccessful route events as unhandled. Reject obsolete v5 transition keys in production and development, and diagnose misplaced setup internal-event declarations and enqueue-before-rejection mistakes.
- dd5eb47: Preserve context, internal-event, transition metadata, emitted-event, and concrete schema types in public helpers and provided machines. Fix declaration emit for state configurations with parameterized callbacks and registered actors. Reject incompatible `extend()` source replacements and nonexistent literal `matches()` states. Widen schema-free async outputs using ordinary TypeScript inference. Reduce validator state-constraint cost and check transforming schemas independently in every state.

## 6.0.0-alpha.64

### Minor Changes

- 26378e5: Add experimental pure actor-system transitions with immutable system snapshots,
  external effects as data, and chronological virtual time across actors.
  
  ```ts
  const systemLogic = { root: machine };
  const [snapshot] = initialSystemTransition(systemLogic, { input });
  const [nextSnapshot, effects] = systemTransition(systemLogic, snapshot, snapshot.root, event);
  const [laterSnapshot] = advanceSystemTime(systemLogic, nextSnapshot, { time: 4000 });
  ```
  
  `SimulatedClock` now runs callbacks at each timer's deadline before reaching the
  requested time, including intermediate timers created during those callbacks.
  Large timer batches advance efficiently while preserving deadline and insertion
  order. Subscription completion/error mappings arrive before native child
  notifications, matching live actors.
- 295a705: Durable executions preserve timer deadlines in checkpoints persisted after `executeEffects()` succeeds. Adapters can provide an absolute `now()` clock shared across restores and replay. Root error snapshots no longer also trigger an unhandled global throw; explicit hosts handle the snapshot, while `run()` rejects with its error.
  
  `createMachineFromConfig()` retains named actor sources so `.provide({ actors })` can replace them, including when restoring children.
  
  Reserved `xstate.*` transition descriptors are accepted without losing exact declared event payload types. Machines created from `never` configs no longer trigger excessive type instantiation in generic consumers.
  
  ```ts
  await execution.executeEffects(effects);
  const checkpoint = machine.getPersistedSnapshot(snapshot);
  ```
- 8e509ae: Add `setup(...).createInvoke(...)` for typed inline invocations. The helper infers actor input, completion output, errors and snapshots from its `src` logic. Async functions can be authored directly in `src`, with optional `schemas.input`, `schemas.output` and `schemas.error`. Without an output schema, completion output is inferred from the async return value. Inline calls also infer the enclosing state's narrowed context, state input and transition targets, including alongside registered actor sources.
  
  Actors whose input excludes `undefined` require an input value or mapper. Invokes check their child IDs and source compatibility against `schemas.children` declared in either the setup or machine.
  
  ```ts
  invoke: s.createInvoke({
    schemas: { input: types<{ userId: string }>() },
    input: ({ context }) => ({ userId: context.userId }),
    src: async ({ input }) => ({ name: input.userId }),
    onDone: ({ event }) => ({
      context: { name: event.output.name }
    })
  })
  ```

## 6.0.0-alpha.63

### Minor Changes

- d6dbf41: Add experimental `execution.restore(persistedSnapshot)` to `xstate/durable` for
  resuming checkpoints without sending a synthetic event or replaying entry
  actions. Execute the returned effects to resume active embedded children and
  pending timers. Restored child startup uses the host adapter, including nested
  children. Timers with a persisted wall-clock start keep their original deadline,
  including time spent waiting to execute effects or starting children.
  
  ```ts
  const execution = createDurable(machine, {
    ...adapter,
    transitionIndex: checkpoint.nextTransitionIndex
  });
  const [snapshot, effects] = execution.restore(checkpoint.snapshot);
  await execution.executeEffects(effects);
  ```

## 6.0.0-alpha.62

### Minor Changes

- 9003cf1: ### Removed
  
  The deprecated top-level `internalEvents` machine config key and the deprecated `state` actor option are removed.
  
  Declare private events in `schemas.internalEvents`:
  
  ```ts
  // Before
  createMachine({
    schemas: { events: { start: z.object({}), tick: z.object({}) } },
    internalEvents: ['tick'] as const
    // ...
  });
  
  // After
  createMachine({
    schemas: {
      events: { start: z.object({}) },
      internalEvents: { tick: z.object({}) }
    }
    // ...
  });
  ```
  
  Restore a persisted snapshot with the `snapshot` option:
  
  ```ts
  // Before
  createActor(machine, { state: persistedSnapshot });
  
  // After
  createActor(machine, { snapshot: persistedSnapshot });
  ```
  
  In development builds, a config with a top-level `internalEvents` key throws an error naming `schemas.internalEvents`, and passing `state` to `createActor(...)` throws an error naming `snapshot`.

### Patch Changes

- 5228c00: Infer the current service requirements of actions and actors replaced with `machine.provide`. Require declared actor input in `createActorAtoms`, consistently with `createEffectActor`.
  
  Effect tasks and streams now release their resources when they complete, fail or are cancelled. Actor shutdown waits for task cleanup before releasing resources shared for the actor's lifetime. Use `withActorScope` around an acquisition to keep its resource until the owning Effect actor stops:
  
  ```ts
  import { Effect } from 'effect';
  import { withActorScope } from '@xstate/effect';
  
  const session = Effect.acquireRelease(
    Effect.succeed({ id: 'session' }),
    () => Effect.log('Session closed')
  ).pipe(withActorScope);
  ```
  
  Improve XState Effect guides with complete, tested workflow, stream, inspection and React examples.
- 77cad04: Resolve `after` delays and state timeout functions with context updated by the same state's `entry` function.
  
  State timers are scheduled after the entry function's queued actions. Entry cancellation runs before scheduling; cancellation from a later event handler still cancels an active timer.
  
  ```ts
  waiting: {
    entry: () => ({ context: { ms: 300 } }),
    after: { d: { target: 'done' } }
  }
  // With delays: { d: ({ context }) => context.ms }, waits 300ms.
  ```

## 6.0.0-alpha.61

### Minor Changes

- 3e024f9: `createAsyncLogic` accepts `schemas.error`. It types the actor's `error` snapshot field and `event.error` in the invoking machine's `onError`. Without it, the error stays `unknown`, so reading properties from it is a type error.
  
  ```ts
  const fetchUser = createAsyncLogic({
    schemas: {
      output: z.object({ name: z.string() }),
      error: z.object({ code: z.string() }),
    },
    run: async () => ({ name: "David" }),
  });
  
  setup({ actors: { fetchUser } }).createMachine({
    invoke: {
      src: "fetchUser",
      onError: ({ event }) => {
        event.error.code; // string
      },
    },
  });
  ```
  
  Without `schemas.error`, narrow `event.error` before reading from it.
  
  With a `timeout`, the error type also includes `TimeoutError`, so narrow before reading schema fields:
  
  ```ts
  onError: ({ event }) => {
    if (event.error instanceof TimeoutError) return;
    event.error.code; // string
  };
  ```
- 3e024f9: Children declared in `schemas.children` now contribute their completion events to the event union seen by `entry`, `exit`, guards and transition functions. `assertEvent(event, 'xstate.done.actor')` narrows `event.output` to the child's output type, and `event.actorId` to the declared ids.
  
  ```ts
  setup({
    actors: { fetchUser },
    schemas: {
      children: { fetch: z.custom<ActorRefFromLogic<typeof fetchUser>>() }
    }
  }).createMachine({
    invoke: { id: 'fetch', src: 'fetchUser' },
    entry: ({ event }) => {
      assertEvent(event, 'xstate.done.actor');
      event.output.name; // string
    }
  });
  ```
  
  Code that assumed every event in these positions is a declared public event may need a narrowing check first.
- 73fa80b: Entry and exit functions now receive `stateNode`, the state node being entered or exited.
  
  ```ts
  createMachine({
    initial: 'a',
    states: {
      a: {
        entry: ({ stateNode }, enq) => {
          enq(() => console.log('Entered', stateNode.id));
        }
      }
    }
  });
  ```
- 11c6f52: `createFSM` from `xstate/fsm` now follows the `(snapshot, event) => [snapshot, effects]` protocol used by all actor logic. `fsm.transition(...)` returns a `[nextSnapshot, effects]` tuple, where `effects` is always empty, and snapshots include `status: 'active'`. An FSM can now run in `createActor` and be passed to `transition()` and `initialTransition()`.
  
  Before:
  
  ```ts
  let state = fsm.initialState;
  state = fsm.transition(state, { type: 'toggle' });
  ```
  
  After:
  
  ```ts
  let state = fsm.initialState;
  [state] = fsm.transition(state, { type: 'toggle' });
  
  // Run it as an actor
  import { createActor } from 'xstate';
  
  const actor = createActor(fsm).start();
  actor.send({ type: 'toggle' });
  actor.getSnapshot().value; // 'active'
  ```
- 97e9166: `getMicrosteps()` and `getInitialMicrosteps()` now return the transitions taken in each microstep as a third tuple element, including eventless transitions and transitions for raised events.
  
  ```ts
  import { getMicrosteps } from 'xstate';
  
  for (const [snapshot, actions, transitions] of getMicrosteps(
    machine,
    snapshot,
    event
  )) {
    console.log(transitions.map((t) => `${t.source.id} -> ${t.eventType}`));
  }
  ```
- d62cdc7: One event now has a single microstep bound: `options.maxIterations`, which defaults to `1000`. Exceeding it throws the new exported `InfiniteTransitionError`, whose message names the actor id, the event and the last five states visited. Previously a hard-coded limit of 1000 applied regardless of `maxIterations`, so raising the limit had no effect.
  
  ```ts
  import { createMachine, InfiniteTransitionError } from 'xstate';
  
  const machine = createMachine({
    options: { maxIterations: 5000 },
    // ...
  });
  ```
- aa49aee: ### Removed
  
  - `createFSM` and the `FSM*` types are no longer exported from the root `xstate` entry. Import them from `xstate/fsm`.
  - The empty `xstate/actions`, `xstate/guards`, `xstate/invoke`, and `xstate/dev` folders are no longer published.
  
  ### Changed
  
  - `xstate/graph`: `getStateNodes(stateNode)` is renamed to `getDescendantStateNodes(stateNode)` so it no longer shares a name with the root `getStateNodes(stateNode, stateValue)`.
  
  ```ts
  import { createFSM } from 'xstate/fsm';
  import { getDescendantStateNodes } from 'xstate/graph';
  ```
- 8576291: Remove the `@xstate.deadletter` inspection event; observe undelivered events with the `onRejectedEvent` option. The inspection protocol is now exactly `@xstate.actor` and `@xstate.transition`. In `@xstate/effect`, `deadLetters(actor)` now streams `EventRejection` objects.
  
  ```ts
  createActor(machine, {
    onRejectedEvent: (rejection) => {
      console.log(rejection.event.type, rejection.reason, rejection.issues);
    }
  });
  ```
  
  Undelivered events are also available through `system.onRejectedEvent(listener)`, which accepts any number of listeners added at any time and returns a subscription. The `onRejectedEvent` option registers a listener the same way.
  
  ```ts
  const subscription = actor.system.onRejectedEvent((rejection) => {
    console.log(rejection.event.type, rejection.reason);
  });
  subscription.unsubscribe();
  ```
- aa49aee: ### Removed
  
  - `getInitialSnapshot(logic, input?)` and `getNextSnapshot(logic, snapshot, event)`. Use `initialTransition(...)` and `transition(...)`, which return `[snapshot, effects]`.
  - The deprecated type aliases `NoInfer` (use the built-in `NoInfer`), `AnyInterpreter` (use `AnyActor`), and `ResolvedStateMachineTypes`.
  
  ```ts
  import { initialTransition, transition } from 'xstate';
  
  const [initial] = initialTransition(machine, input);
  const [next] = transition(machine, initial, { type: 'NEXT' });
  ```
- 97e9166: Removed `createTestModel` and `TestModel` from `xstate/graph`; use `@xstate/test`. The types used only by them (`TestModelOptions`, `TestParam`, `TestPath`, `TestPathResult`, `TestStepResult`, `TestMeta`, `EventExecutor`) and `createShortestPathsGen`/`createSimplePathsGen` are removed too. `xstate/graph` keeps its path traversal functions.
  
  ```ts
  // Before
  const model = createTestModel(machine, {
    events: [
      { type: 'SUBMIT', zip: '12345' },
      { type: 'SUBMIT', zip: 'abc' },
      { type: 'CANCEL' }
    ]
  });
  for (const path of model.getShortestPaths()) await path.test(params);
  
  // After: `events` is keyed by event type; each payload becomes a named case
  import * as fc from 'fast-check';
  import { testPaths } from '@xstate/test';
  
  await testPaths(machine, {
    events: {
      SUBMIT: [
        { case: 'valid', generate: fc.constant({ zip: '12345' }) },
        { case: 'invalid', generate: fc.constant({ zip: 'abc' }) }
      ]
    },
    samples: 1,
    sut
  });
  ```
  
  Event types without a payload, such as `CANCEL`, need no entry.
- 73fa80b: `createActor(machine)` now requires `input` when the machine declares an input schema whose type does not accept `undefined`. Restoring from a persisted `snapshot` does not require `input`.
  
  ```ts
  const machine = setup({
    schemas: { input: z.object({ id: z.string() }) }
  }).createMachine({});
  
  createActor(machine); // type error
  createActor(machine, { input: { id: 'a' } }); // ok
  createActor(machine, { snapshot: persisted }); // ok
  ```
- aa49aee: ### Removed
  
  - The `xstate/scxml` entry point moved to the new `@xstate/scxml` package. `xstate` no longer depends on `saxes`.
  
  ```ts
  // Before
  import { createMachineFromSCXML } from 'xstate/scxml';
  
  // After (npm i @xstate/scxml)
  import { createMachineFromSCXML } from '@xstate/scxml';
  ```
- d62cdc7: `enq.sendTo(...)` to a missing target no longer errors the sending actor. Sending to an `undefined` ref, to a child id with no running child, or to `parent` from a root actor now produces a dead letter with reason `'missingTarget'`: the actor stays `active`, `onRejectedEvent` receives the event (with `targetId` and `sourceRef`), and development builds log a warning naming the sender and the target. State `onError` handlers no longer receive `xstate.error.communication` for these sends.
  
  ```ts
  const actor = createActor(machine, {
    onRejectedEvent: (rejection) => {
      if (rejection.reason === 'missingTarget') {
        console.log(rejection.event, rejection.targetId);
      }
    }
  });
  ```
- d62cdc7: Actors are single-use. Calling `start()` on an actor after `stop()` now throws `Actor <id> was stopped and cannot be restarted. Create a new actor with createActor().` in all builds, instead of silently doing nothing. Calling `start()` on a running actor, or on an actor that already completed or errored, is still a no-op.
  
  ```ts
  actor.stop();
  actor.start(); // throws
  
  const next = createActor(machine).start();
  ```
- 3e024f9: When delays are declared (`setup({ delays })` or `createMachine({ delays })`), each `after` key must be a declared delay name, a number of milliseconds or a duration string such as `'5s'`. The error now names the offending key. Duration strings are no longer rejected when named delays are declared. Duration keys are checked against the forms the runtime parses: integer milliseconds (`'250ms'`), decimal seconds (`'1.5s'`) and ISO 8601 durations (`'PT1M30S'`). Malformed keys such as `'Pfoo'` or `'1.5ms'` are type errors.
  
  ```ts
  setup({ delays: { retryDelay: 1_000 } }).createMachine({
    initial: 'waiting',
    states: {
      waiting: {
        after: {
          // Type error: Delay 'retryDelya' is not declared in delays.
          retryDelya: { target: 'retrying' }
        }
      },
      retrying: {}
    }
  });
  ```
  
  Fix the name, or declare the delay in `delays`.
  
  At runtime, a delay that is neither a configured delay name nor a valid duration string now errors the actor with `Invalid delay "…"` instead of firing immediately.
- 3e024f9: When `schemas.events` is declared, every key in a state's `on` map must match a declared event type. Wildcards (`'*'`, `'user.*'`) and reserved `xstate.*` event types remain allowed. Machines without `schemas.events` are unchanged.
  
  ```ts
  setup({
    schemas: { events: { toggle: z.object({}) } }
  }).createMachine({
    on: {
      // Type error: Event type 'toggel' is not declared in schemas.events.
      toggel: { target: '.active' }
    }
  });
  ```
  
  Fix the typo, or declare the event in `schemas.events`.
- d62cdc7: Unhandled events are now observable.
  
  - `transition(logic, snapshot, event)` returns the same snapshot object and no effects when no transition handles the event. A handled event always returns a new snapshot object, including a transition function that returns `{}`.
  - New `isUnhandled(previousSnapshot, result)` helper.
  - New `onUnhandledEvent(event, snapshot)` option for `createActor(...)`.
  - Development builds warn once per event type per actor. Internal `xstate.*` events are not reported.
  
  ```ts
  import { createActor, isUnhandled, transition } from 'xstate';
  
  const result = transition(machine, snapshot, { type: 'unknown' });
  isUnhandled(snapshot, result); // true
  
  createActor(machine, {
    onUnhandledEvent: (event, snapshot) => {
      console.log(`${event.type} not handled in`, snapshot.value);
    }
  });
  ```
- ef251fa: Development builds now report leftover v5 configuration (`cond`, `types`, string actions, …) with the v6 replacement instead of ignoring it.
  
  ```ts
  // Before: `cond` was silently ignored, so the transition was always taken
  createMachine({
    initial: 'idle',
    states: {
      idle: {
        on: { submit: { target: 'sending', cond: ({ context }) => context.valid } }
      },
      sending: {}
    }
  });
  // Now throws: Transition "submit" in state "(machine).idle" uses "cond",
  // which was removed. Use an inline transition function instead: ...
  
  // After
  createMachine({
    initial: 'idle',
    states: {
      idle: {
        on: {
          submit: ({ context }) => {
            if (!context.valid) return;
            return { target: 'sending' };
          }
        }
      },
      sending: {}
    }
  });
  ```
  
  `cond`, object-form `guard`, transition `actions`, non-function `entry`/`exit`, `types`, `tsTypes` and `schema` throw. `services`, `activities`, `predictableActionArguments`, `preserveActionOrder`, `strict` and `devTools` log a warning. Machines built with `createMachineFromConfig` or `createMachineFromSCXML` are not checked.

### Patch Changes

- 0fe9afe: React Fast Refresh keeps the running actor and its state when you edit a machine. In development builds, `useActorRef()`, `useActor()` and `useMachine()` switch the running actor to the edited machine, so the current state and context are kept, including context that holds DOM elements or cyclic objects. If the edited machine cannot represent the current state, the actor restarts from the edited machine. Production builds are unaffected.
- 73fa80b: Final states are now inert everywhere, including final regions of a parallel state, matching SCXML: they take no transitions and their invoked actors are not created or started. In development, `createMachine` warns when any final state declares `invoke`, `on` or `after`.
  
  Move transitions off a final region onto a non-final state:
  
  ```ts
  region: {
    initial: 'active',
    states: {
      active: { on: { NEXT: { target: 'done' } } },
      done: { type: 'final' }
    }
  }
  ```
- 8576291: Persisting a snapshot whose `context` contains a circular reference now throws a descriptive error instead of a `RangeError` (maximum call stack size exceeded). Shared references that are not circular still persist.
  
  ```ts
  const node: Record<string, unknown> = {};
  node.self = node;
  const machine = createMachine({ id: 'tree', context: { node } });
  
  createActor(machine).getPersistedSnapshot();
  // Error: Cannot persist actor "tree": circular reference at context.node.self
  ```
- 8576291: In development builds, `getPersistedSnapshot()` warns when `context`, `output`, `error` or state inputs contain a value that does not survive a JSON round-trip: a function, symbol, `BigInt`, `NaN` or `Infinity`, `Map`, `Set` or circular reference. The warning names the path of the first such value.
- d62cdc7: Restoring a snapshot whose state has `always` transitions or is a choice state now logs a development warning: restored snapshots are not re-evaluated, so those eventless transitions do not run until the next event.
- d62cdc7: A persisted snapshot that fails to restore (for example, an unknown state in `value` or a machine id mismatch) now produces a full machine snapshot with `status: 'error'` and the failure as `error`, instead of a bare `{ status, output, error }` object. `snapshot.matches(...)`, `snapshot.can(...)` and the other snapshot methods keep working.
- d62cdc7: Restoring a persisted snapshot with `status: 'stopped'` now yields a stopped actor. Previously the restored actor kept processing events, running transitions and actions while reporting `status: 'stopped'`.
- d62cdc7: A transition function that returns a promise now throws a descriptive execution error (recoverable with a state `onError`) instead of leaving the actor unchanged with an internal error. The returned promise's rejection is observed, so no unhandled rejection is reported. Calling `enq.*` after the transition function returned now throws in development and does nothing in production.

## 6.0.0-alpha.60

### Patch Changes

- 6b1a631: Machine snapshots keep their machine-specific methods, such as `snapshot.matches(...)`, when initialization fails (for example, when the `context` factory throws).
- 2b6ee77: Fix declaration emit for machines with registered actors and many inline callbacks.

## 6.0.0-alpha.59

### Patch Changes

- 69b6663: Stop child actors and their timers and subscriptions when an unhandled parent error occurs, including when a stop action has not executed yet.
  
  Keep `useActorRef` observers subscribed when the actor is replaced, and subscribe before the replacement starts.
- 69b6663: Support state names and effect keys such as `__proto__`, `constructor`, and `toString`, including persisted effect restoration. Run every attachment cleanup when an earlier cleanup throws, while preserving the original error.
- 69b6663: Fix published TypeScript declarations so applications can check XState with `skipLibCheck: false`.
- 69b6663: Restore callback subscriptions and active keyed effects. Retry interrupted local async steps while reusing completed outcomes and sharing concurrent same-key work. Pending step callers reject when their actor terminates. Interrupted external side effects require idempotency keys.
  
  Keep SCXML condition errors and transition evaluation isolated between actors, and process condition errors without waiting for state entry.
  
  Replay finite graph event sequences without exploring every reachable state, initialize graph traversal once, and support arbitrary serialized state and event keys. Improve adjacency traversal for large graphs. Keep simulated clocks usable after a timer callback throws.
- 69b6663: Events declared in `schemas.internalEvents` are now excluded from `actor.send` and `actor.trigger` in the published type declarations, matching the behavior already available when building against source. Both exact keys and wildcard keys are excluded.
  
  ```ts
  const uploadMachine = setup({
    schemas: {
      events: { start: types<{}>() },
      internalEvents: {
        tick: types<{}>(),
        'progress.*': types<{ bytes: number }>()
      }
    }
  }).createMachine({
    /* ... */
  });
  
  const actor = createActor(uploadMachine);
  
  actor.send({ type: 'start' }); // ok
  actor.send({ type: 'tick' }); // type error
  actor.send({ type: 'progress.chunk', bytes: 256 }); // type error
  actor.trigger.tick(); // type error: `tick` is not on `trigger`
  ```
- 69b6663: A persisted snapshot's `children` is now typed, so reading a persisted child no longer needs a cast. The new `PersistedActorRef` type describes both forms: an embedded child carries its own `snapshot`, while a child persisted by address carries `remote: true` and leaves its state with the runtime that owns it.
  
  ```ts
  const persisted = actor.getPersistedSnapshot({ embedChildren: false });
  
  persisted.children.auditor.address; // string | undefined
  persisted.children.auditor.src; // string
  ```
- 69b6663: A leftover v5 `types` key in a machine config is now a compile error instead of being accepted and silently ignored. The error names the replacement:
  
  ```ts
  createMachine({
    // Error: `types` was replaced by `schemas` in v6. Declare `context`,
    // `events` and the other contracts under `schemas`, or run
    // `xstate-codemod migrate --transform types-to-schemas`.
    types: {} as { context: { count: number } },
    context: { count: 0 }
  });
  ```
  
  Declare the contracts under `schemas` instead:
  
  ```ts
  createMachine({
    schemas: { context: types<{ count: number }>() },
    context: { count: 0 }
  });
  ```

## 6.0.0-alpha.58

### Patch Changes

- a50ea84: Machine output is now inferred as the union of the top-level final states' output types when no `schemas.output` or root `output` is declared. Previously, declaring `schemas.output` was required to get a typed result from `toPromise(actor)` or `snapshot.output`.
  
  ```ts
  const machine = setup({}).createMachine({
    initial: 'working',
    states: {
      working: {
        on: {
          resolve: { target: 'succeeded' },
          reject: { target: 'failed' }
        }
      },
      succeeded: {
        type: 'final',
        output: () => ({ status: 'ok' as const })
      },
      failed: {
        type: 'final',
        output: { status: 'error' as const }
      }
    }
  });
  
  // OutputFrom<typeof machine> is
  // { status: 'ok' } | { status: 'error' }
  ```
- 98160ed: Importing only `xstate/fsm` now typechecks on its own. Previously, an fsm-only program failed with `Property 'observable' does not exist on type 'SymbolConstructor'` errors because the `Symbol.observable` type augmentation lived in the main entry. The `xstate/fsm` entry also no longer pulls the main entry's full type surface into the program, so editors and `tsc` check far less code for fsm-only consumers.

## 6.0.0-alpha.57

### Patch Changes

- 50184a8: Fixed declaration emit for machines and setups created with `setup({ states })`.
  A package that exported one could not be built with `declaration: true`: the
  emitted types reached for `ActiveStateContext` and a handful of private marker
  types that were never exported from the package entry point, so consumers saw
  TS2742 ("cannot be named without a reference to xstate/dist/...") or TS4023 on
  xstate's internal `unique symbol`s.
  
  The types declaration emit needs are now public — `ActiveStateContext`,
  `RootContextMarker`, `ChoiceStateNodeConfig`, `RegularStateNodeConfig`, and the
  strict-target markers — and the private state-schema symbols live behind named
  marker types instead of inline computed keys, so emit references a name rather
  than expanding a symbol it cannot write down.

## 6.0.0-alpha.56

### Patch Changes

- f7642bf: Fixed generic type helpers that accidentally restricted invocation transition metadata, state input, and transition children. `AnyInvokeDefinition`, `AnyStateNodeConfig`, and `AnyTransitionConfigFunction` now preserve arbitrary types in these positions when inspecting or accepting configurations from different machines.

## 6.0.0-alpha.55

### Minor Changes

- dcc21df: Route rejected promises returned from custom actions to the actor's error handling, so a state's `onError` catches a failed async action instead of leaving an unhandled rejection. A rejection that was previously ignored now errors the actor when no `onError` handles it.
  
  ```ts
  const machine = createMachine({
    initial: 'active',
    states: {
      active: {
        on: {
          SAVE: (_, enq) => {
            enq(() => saveToServer()); // returns a Promise
          }
        },
        onError: { target: 'failed' }
      },
      failed: {}
    }
  });
  ```
  
  Add the `ErrorFrom` type helper. `invoke.onError` events are typed from the invoked actor's error type when the actor logic declares one.
  
  Add an optional `passive` flag to `Observer`. A passive observer only tracks the actor's lifecycle and does not count as an error handler, so an unhandled actor error is still reported when every observer with an `error` callback is passive.
  
  An unhandled actor error is now reported one macrotask later than before, and a subscriber with an `error` callback that attaches in that window takes the error instead. Tests that advance fake timers by a single tick to observe the report need one more tick.

### Patch Changes

- df13f58: Fix TS4023 when exporting machines with state-level context schemas and function-form transitions while TypeScript declaration generation is enabled.

## 6.0.0-alpha.54

### Minor Changes

- 8b0d3e7: State and transition metadata can now use separate schemas:
  
  ```ts
  const machine = createMachine({
    schemas: {
      meta: z.object({ label: z.string() }),
      transitionMeta: z.object({ trackingId: z.number() })
    },
    meta: { label: 'Root' },
    on: {
      NEXT: { meta: { trackingId: 42 } }
    }
  });
  ```
  
  When `transitionMeta` is omitted, `schemas.meta` continues to apply its type to
  both state and transition metadata.

### Patch Changes

- 384e5d6: `actor.getPersistedSnapshot()` is now assignable to `PersistedSnapshotFrom<typeof machine>`, so persisted snapshots can be annotated with the public type instead of `ReturnType<Actor<typeof machine>['getPersistedSnapshot']>`:
  
  ```ts
  import { createActor, type PersistedSnapshotFrom } from 'xstate';
  
  const snapshot: PersistedSnapshotFrom<typeof machine> =
    createActor(machine).getPersistedSnapshot();
  
  snapshot.context; // typed from the machine
  ```
  
  Event executors passed to `path.test()` from `xstate/graph` now receive the full event, payload included, instead of just `{ type }`:
  
  ```ts
  await path.test({
    events: {
      // `event.card` used to require an `Extract<...>` cast
      pay: ({ event }) => ui.pay(event.card)
    }
  });
  ```
- cd98aed: Preserve a state's existing input when a transition targets that state without
  reentering it. Reentering transitions continue to replace the state input.
- 2044d05: Send events to statically declared children by id. Events are checked against
  the actor-ref protocol declared in `schemas.children`.
  
  ```ts
  createMachine({
    schemas: {
      children: {
        worker: types<ActorRefFromLogic<typeof workerLogic>>()
      }
    },
    on: {
      notify: (_, enq) => {
        enq.sendTo('worker', { type: 'notify' });
      }
    }
  });
  ```

## 6.0.0-alpha.53

### Patch Changes

- 010298e: Named guards are now plain predicate functions. A guard receives only the arguments you pass it — the transition args object is no longer injected first. Pass values from `context` or the event explicitly:
  
  ```ts
  const machine = createMachine({
    context: { count: 0 },
    guards: {
      // Previously: isAbove: (args, threshold) => args.context.count > threshold
      isAbove: (count: number, threshold: number) => count > threshold,
      isEnabled: () => true
    },
    initial: 'a',
    states: {
      a: {
        on: {
          NEXT: ({ context, guards }) => {
            if (guards.isAbove(context.count, 3) && guards.isEnabled()) {
              return { target: 'b' };
            }
          }
        }
      },
      b: {}
    }
  });
  ```
  
  Exception: guards referenced declaratively from serialized JSON or SCXML machines (`guard: { type, params }`) are invoked by the runtime and still receive the transition args object first, then `params` — the runtime is the caller there and has nothing else to pass.
- c405428: Fixed framework adapter snapshot inference in projects that enable `exactOptionalPropertyTypes`.
  
  ```ts
  const actor = createActor(machine);
  const count = useSelector(actor, (snapshot) => snapshot.context.count);
  ```

## 6.0.0-alpha.52

### Patch Changes

- 069aadf: Fixed delayed transitions and other built-in effects in minified bundles, preserved hook-owned actors across React StrictMode effect reconnects, and allowed graph utilities to accept machines from duplicate XState package copies.

## 6.0.0-alpha.51

### Minor Changes

- 29dae8c: Improve `setup(...)` state contracts with typed structural metadata, recursive
  state input requirements for composite and parallel entry, history-default
  validation, strongly typed relative targets, and shared input requirements for
  literal target sets.
- b44d9cb: State-level context schemas now refine the root context schema instead of
  replacing it. Declare only the fields narrowed by a state while retaining all
  root context fields in state actions, transitions, and narrowed snapshots.
  Nested states retain active ancestor refinements, and `xstate/fsm` uses the
  same refinement semantics.
  
  ```ts
  const machine = setup({
    schemas: {
      context: z.object({
        requestId: z.string(),
        draft: z.string().optional()
      })
    },
    states: {
      reviewing: {
        schemas: { context: z.object({ draft: z.string() }) }
      }
    }
  }).createMachine({
    context: { requestId: 'req-1' },
    // ...
  });
  ```

## 6.0.0-alpha.50

### Patch Changes

- 7f9fc4f: Invalid external events are now rejected at the delivery boundary instead of erroring the actor or throwing. This covers events whose payload fails a declared runtime validator schema and internal event types (`internalEvents`) sent from outside their owning actor. A rejected event is never delivered: the actor does not transition, does not error, and no API throws.
  
  Rejections are reported through:
  
  - a new `onRejectedEvent` dead-letter hook on `createActor(...)` options, which receives an `EventRejection` describing the event, target, source, origin, reason and validation issues;
  - the `@xstate.deadletter` inspection event, which now also carries the validation `issues` and underlying `error` for boundary rejections;
  - a development-mode console warning.
  
  ```ts
  const actor = createActor(machine, {
    onRejectedEvent: (rejection) => {
      console.log(rejection.event, rejection.reason, rejection.issues);
    }
  });
  ```
  
  Pure `transition(...)` calls no longer throw for invalid external events: the snapshot is returned unchanged with a `@xstate.deadLetter` effect carrying the rejection, so durable hosts can journal rejections and replay stays total even with poisoned queued events. The effect executes through the `deadLetter` runtime operation, so `createDurable(...)` adapters journal rejections by implementing `deadLetter` like any other runtime operation.
  
  Internal faults are unchanged: values the machine produces itself (input, context, output, emitted events and delayed raised events) that fail their schema still error the actor, and pure transitions still throw for them.

## 6.0.0-alpha.49

### Minor Changes

- 501c5e3: Add the self-contained `xstate/fsm` entry point for compact flat finite state
  machines. It exports `createFSM` and `createFSMActor` without including the full
  statechart actor runtime.
  
  ```ts
  import { createFSM, createFSMActor } from 'xstate/fsm';
  
  const logic = createFSM({
    initial: 'inactive',
    states: {
      inactive: { on: { toggle: { target: 'active' } } },
      active: { on: { toggle: { target: 'inactive' } } }
    }
  });
  
  const actor = createFSMActor(logic).start();
  ```
  
  The FSM runtime also supports guarded transitions, context, actions, eventless
  transitions, final states, child actors, delayed events, and snapshot
  persistence for state, context, and self-directed timers. Live inline children
  and timers targeting other actors are rejected at the persistence boundary
  because the compact runtime has no registered actor-source registry.

## 6.0.0-alpha.48

### Patch Changes

- 7601447: Add `createMachineFromSCXML(...)` through the `xstate/scxml` entry point. Converted machines follow strict SCXML behavior for transition selection, executable content, datamodel evaluation, invocation, event metadata, and completion.
  
  ```ts
  import { createMachineFromSCXML } from 'xstate/scxml';
  
  const machine = createMachineFromSCXML(scxml);
  ```

## 6.0.0-alpha.47

### Minor Changes

- 72938f8: Guard and delay source functions are now contextually typed from `schemas` — in `setup({ ... })`, `.extend({ ... })`, and `createMachine({ ... })` — so inline functions get typed `context` and `event` without hand annotations:
  
  ```ts
  const s = setup({
    schemas: {
      context: z.object({ count: z.number() }),
      events: { INC: z.object({ by: z.number() }) }
    },
    guards: {
      // context: { count: number }, event: { type: 'INC'; by: number }
      isPositive: ({ context }) => context.count > 0,
      // additional params after the args object are free-form
      isAbove: ({ context }, threshold: number) => context.count > threshold
    },
    delays: {
      backoff: ({ context }) => context.count * 100
    }
  });
  ```
  
  Guard sources receive the transition args object first (`{ context, event, self, parent, value, children }`), followed by any caller-supplied params — matching how the runtime invokes referenced guards. Delay sources receive `{ context, event, stateNode }`.
  
  Additionally, `enq.stop(...)`, `enq.listen(...)`, and `enq.subscribeTo(...)` now accept any `ActorRef` (such as values typed with `ActorRefFrom<typeof machine>`), instead of requiring the full actor instance type returned by `enq.spawn(...)`.

### Patch Changes

- 6ecc2df: Document durable timer semantics for event-journal hosts.
- fc7454f: Restoring an externally migrated live snapshot now treats its `machine` property as a runtime association rather than persisted version metadata. Persisted snapshots continue validating their nested `{ id, version }` identity and legacy top-level `version` together.
  
  `getNextTransitions(snapshot)` returns an empty array for completed or errored snapshots.
  
  Setup-created machines whose input schema accepts `undefined` no longer require a meaningless `input` property when other actor options are provided, including after `machine.provide(...)`.
  
  Durable adapters can implement `enqueueRootEvent` when the host owns only the execution root's mailbox, without overriding delivery for co-located actors:
  
  ```ts
  const durable = createDurable(machine, {
    enqueueRootEvent: (_source, event) => host.enqueue(event),
    executeAction,
    waitForEvent
  });
  ```
  
  Implement `sendEvent` only when the host owns routing for every target; use `deliverEvent` for co-located delivery. Durable replay guidance now explicitly covers inline entry and exit callbacks.

## 6.0.0-alpha.46

### Patch Changes

- 30eb784: Transition spawning accepts typed registered actor names so durable source identity can be explicit:
  
  ```ts
  const machine = createMachine({
    actors: { worker },
    on: {
      start: (_, enq) => {
        enq.spawn('worker', { id: 'worker' });
      }
    }
  });
  ```
  
  The name determines required input and the returned actor reference type. It is resolved immediately and persisted exactly, so duplicate names may share one logic value and later diverge safely. Logic-value spawning remains supported and uses the first matching registered key; unregistered inline children cannot be persisted.

## 6.0.0-alpha.45

### Patch Changes

- e0dc812: Durable execution DX improvements:
  
  - The drive loop no longer routes root events by hand. `executeEffects` retains the root-addressed events it captures, and `execution.waitForEvent()` hands them out before deferring to the adapter, so the canonical loop is:
  
    ```ts
    let [state, effects] = execution.initialTransition(input);
    await execution.executeEffects(effects);
  
    while (state.status === 'active') {
      [state, effects] = execution.transition(state, await execution.waitForEvent());
      await execution.executeEffects(effects);
    }
    ```
  
    (`executeEffects` now resolves with `void`.)
  
  - `createDurable(logic, adapter, { inspect })` observes the execution's inspection events (`@xstate.actor` / `@xstate.transition`) across the whole live actor tree, including transitions computed by the pure path — the host-side home for operation logs and instrumentation.
  - `execution.getActorRef(snapshot, address)` resolves a logical address against the snapshot's live actor tree, for hosts whose durable mailbox stores addresses as strings.
  - Machine `output` types infer from the config's `output` function when no `schemas.output` schema is declared; a declared schema stays authoritative.
  - `DurableSnapshot` keeps the `status`/`output`/`error` discriminant visible when `TLogic` is an unresolved type parameter, and adapter `waitForEvent` implementations may return plain event objects — generic host libraries no longer need casts.
- e0dc812: A machine's output type is now inferred from its `output` config when no `schemas.output` is declared. A declared `schemas.output` stays authoritative.
  
  ```ts
  const machine = setup({}).createMachine({
    context: { shipped: ['sku-1'] },
    initial: 'done',
    states: { done: { type: 'final' } },
    output: ({ context }) => ({
      status: 'shipped' as const,
      skus: context.shipped
    })
  });
  
  // OutputFrom<typeof machine> is now
  // { status: 'shipped'; skus: string[] } instead of {}
  ```

## 6.0.0-alpha.44

### Minor Changes

- 7156ad5: Add setup state-local output schemas for typed final-state output and nested completion contracts.

## 6.0.0-alpha.43

### Patch Changes

- 39f8431: Durable executions can pin a deterministic identity: `createDurable(machine, { executionId, ... })` makes session ids `<executionId>:<n>`, a deterministic function of actor-creation order, so hosts that journal the execution's own events can replay them — a journaled completion event still matches the child a replay re-creates.
  
  ```ts
  const durable = createDurable(machine, {
    executionId: orderId,
    executeAction,
    waitForEvent
  });
  ```
  
  The new `runLogic` runtime operation makes the invoked async actor the primary durable unit: a developer writes a normal promise and the host journals the whole body as one entry — wrapping the provided thunk in its own step primitive, or re-running the registered logic on a remote executor from the actor's serializable `(src, input)` identity alone. `enq.step` remains for opt-in finer granularity.
  
  ```ts
  runLogic: (actor, exec) => ctx.run(actor.address, exec)
  ```
  
  A remote handle now carries its host-supplied incarnation token as its `sessionId` — one incarnation identity with one staleness rule (a ref that knows its incarnation compares it; one that does not defers to the owning runtime). The persisted `incarnation` field is unchanged.
  
  Docs reposition `enq.step` as the hostless-durability tool (the snapshot is the journal; durable hosts use plain promise actors + `runLogic`), document the portable-action rule (named function + serializable args ships to a remote executor; closures run in-process), and add a "Driving effects yourself" section: `createDurable` is sugar over the pure `transition()` APIs, and hosts may execute the effect objects themselves.
  
  Durable-execution docs now also cover quiescing in-flight steps before registering a durable wait, the ordered-effect replay guarantee, and that `runStep`'s `exec` closure must run in-process.

## 6.0.0-alpha.42

### Minor Changes

- 9ca1707: Add separately declared internal event schemas with `schemas.internalEvents`. Internal events remain fully typed inside machines while staying out of the public actor event protocol. The existing top-level `internalEvents` list remains supported for migration.

## 6.0.0-alpha.41

### Minor Changes

- 14cfdc3: Actors now have deterministic, location-transparent identity.
  
  - Every actor has a logical `address`: the `/`-joined path of actor ids from the root. Root actors are named after their logic's `id`, and children spawned without an explicit id get deterministic per-parent counters keyed by their actor source (`worker:0`, `worker:1`). Addresses are stable across persistence and restore; `sessionId` identifies one incarnation of an address, and completions from a previous incarnation of a local child are dropped.
  - `enq.spawn(actors.x)` records the registered source key so spawned children persist by key.
  - `getEffectDescriptor(effect)` returns a serializable view of any executable effect, with actor references replaced by addresses and actor sources by source keys (payload fields pass through by reference).
  - A host runtime can be installed as `system.runtime`; the built-in local runtime is the default. The new `deliverEvent`, `stopActor` and `terminateActor` helpers expose the local behaviors for custom runtimes to delegate to.
  - `createDurable` (from `xstate/durable`) adapters carry their runtime operations directly (`sendEvent`, `scheduleTimer`, …), and the execution installs them on every snapshot's actor system; it exposes `rootAddress` and `getActorRef(snapshot)`, tags every effect with a serializable `descriptor`, and `executeEffects` resolves only when every transitively initiated runtime operation has been accepted — returning the events addressed to the root actor for the durable loop. Breaking for existing adapters: during `executeEffects`, root-addressed events no longer reach any runtime `sendEvent` (including per-effect `runtime()` implementations) — drain them from the `executeEffects` result instead. While the loop is parked in `waitForEvent`, a root-addressed event reaches `sendEvent` like any other target, and the host should enqueue it in its own mailbox. Runtime objects are also wrapped before effects see them, so identity comparisons and extra non-runtime properties on the returned object are not preserved.
  - `getPersistedSnapshot(snapshot, { embedChildren: false })` persists children by logical address, leaving each child's state with the runtime that owns it; restoring an address-only child produces a location-transparent handle whose sends route through the system runtime.
  - Explicit child ids are unique per parent: spawning or invoking with an id already held by a live sibling throws (ids stopped earlier in the same transition stay reusable). Previously a duplicate id silently created a second running actor at the same address. A transition to a history state that restores its own source now exits and reenters the source, so its invoked actors restart instead of leaking.
  - Undeliverable events are reported through the new `deadLetter` runtime operation and a `@xstate.deadletter` inspection event. Delivery stays at-most-once — this is observability, not retry.
  - A persisted remote child entry round-trips an optional opaque `incarnation` token. XState never stamps one, but when a host does, completions from a different incarnation of the address are dropped and `sendTo` effect descriptors journal the target's token.
  - `createDurable` exposes `machineId` and `machineVersion` so hosts can pin an execution's journal to the machine version that produced it.
  - Async-actor steps (`enq.step`) route through the new `runStep` runtime operation. The built-in behavior memoizes results in the actor's own snapshot as before; a durable host implements `runStep` to own the step journal, replaying memoized results without re-running the step. The `runStep` helper export exposes the built-in behavior.
  - Serialized actor references (`Actor.toJSON`, persisted context refs) carry `xstate$type: 'actorRef'` instead of the v5 `xstate$$type: 1` marker. Migrate v5-persisted context refs with `machineVersions` if you restore them.
  - Timers persisted from a running actor carry their wall-clock start (`startedAt`); restoring the snapshot schedules the remaining time toward the original deadline (clamped to the declared delay), so a timer past due fires immediately instead of restarting its full delay. Pure-transition snapshots carry no timestamp and restart the declared delay.
  
  ```ts
  const durable = createDurable(machine, {
    sendEvent: (source, target, event) =>
      host.send(source?.address, target.address, event),
    executeAction: (action, { id }, runtime) =>
      host.runAction(id, () => action.exec(runtime)),
    waitForEvent: ({ id }) => host.waitForEvent(id)
  });
  ```

## 6.0.0-alpha.40

### Minor Changes

- 107d0c2: Represent historical machine versions with Standard Schema snapshot and event
  descriptors instead of retaining their executable machines. Versioned machines
  expose the same `snapshotSchema` and `eventSchema` interface. Machine-backed
  snapshot schemas default omitted history and timer records during migration.
  
  ```ts
  const versions = machineVersions([
    {
      id: 'checkout',
      version: '1',
      snapshotSchema: checkoutV1Snapshot,
      eventSchema: checkoutV1Event
    },
    checkoutV2
  ]);
  
  const snapshot = await versions.migrateSnapshot(persisted, {
    to: '2',
    migrations: {
      '1': (snapshot) => ({
        ...snapshot,
        context: { total: snapshot.context.count }
      })
    }
  });
  ```

### Patch Changes

- 2e77ff6: `actor.getPersistedSnapshot()` is now typed to the actor’s logic, so persist/restore round-trips through `createActor(logic, { snapshot })` no longer require a cast. Restoring a snapshot into a machine with a different `id` is a type error, while snapshots from other versions of the same machine remain assignable (for runtime migration via `migrate`).
  
  ```ts
  const actor = createActor(machine).start();
  const snapshot = actor.getPersistedSnapshot();
  
  // No cast needed:
  const restored = createActor(machine, { snapshot }).start();
  ```

## 6.0.0-alpha.39

### Patch Changes

- 7a7e564: Fixed a bug where `enq.subscribeTo(…)` and `enq.listen(…)` silently did nothing when called inside a transition function. They now work the same as in `entry` actions:
  
  ```ts
  const machine = createMachine({
    on: {
      start: (_, enq) => {
        const child = enq.spawn(childLogic);
        enq.subscribeTo(child, {
          done: (output) => ({ type: 'childDone', output })
        });
      },
      childDone: ({ event }) => {
        // event.output is the child's output
      }
    }
  });
  ```
- 4e6dbfd: Named imports from the root `xstate` entry (such as the actor logic creators and `SpecialTargets`) now work in all environments, including tools that load the package as CommonJS.
  
  ```ts
  import { createAsyncLogic } from 'xstate'; // now works everywhere
  ```
- 20a52b9: Optional event payload fields declared with `types()` are now preserved instead of being made required:
  
  ```ts
  const machine = setup({
    schemas: {
      events: {
        submit: types<{ email: string; referrer?: string }>()
      }
    }
  }).createMachine({
    // ...
  });
  
  // referrer can now be omitted
  actor.send({ type: 'submit', email: 'a@b.co' });
  ```
  
  Payloads inferred from validator libraries (e.g. Zod) are still wrapped in `Required<>`.
- 20a52b9: `snapshot.value` is now structurally typed from the machine config instead of the generic `StateValue` type. Flat machines get a union of state keys, and parallel machines get an object type with a key per region:
  
  ```ts
  const machine = createMachine({
    type: 'parallel',
    states: {
      bold: { initial: 'off', states: { off: {}, on: {} } },
      italic: { initial: 'off', states: { off: {}, on: {} } }
    }
  });
  
  const value = createActor(machine).getSnapshot().value;
  // { bold: 'off' | 'on'; italic: 'off' | 'on' }
  ```
- 90a173a: Fixed `createSystem(...).setup(...)` to preserve runtime validator types alongside typed actor registries. Validated setups now reject unsupported transforming schemas and carry validation into derived setups.
  
  Runtime validation can now also be installed on a derived setup when its inherited schemas are compatible:
  
  ```ts
  import { setup } from 'xstate';
  import { standardSchemaValidator } from 'xstate/validation';
  import { z } from 'zod';
  
  const validated = setup({
    schemas: { input: z.object({ id: z.string() }) }
  }).extend({ validator: standardSchemaValidator() });
  ```

## 6.0.0-alpha.38

### Patch Changes

- 8aaac46: Restoring a persisted snapshot whose state value references a state that no longer exists on the machine now throws a descriptive error, e.g.:
  
  ```
  Persisted snapshot references state 'reviewing' which does not exist on machine 'order-approval'.
  ```
  
  Nested state values report the full state path (e.g. `'active.reviewing'`), and parallel state regions are validated as well.

## 6.0.0-alpha.37

### Minor Changes

- 86f7303: Add an experimental, host-neutral durable execution helper at `xstate/durable`.
  It assigns stable IDs to effects and event waits from pure transitions while
  leaving durable execution, timers, messaging and child actors to the host.
  Hosts can read `nextTransitionIndex` after every transition for checkpointing.
  
  ```ts
  const durable = createDurable(machine, adapter);
  const output = await durable.run(input);
  ```

### Patch Changes

- 6df07b8: Fixed `invoke.onDone` transition argument inference when actor logic is passed directly as `src` in a machine with two or more differently-typed registered actors. Previously, the transition function's arguments collapsed to `any` (`event.output` was unusable without annotations); now `event.output` is inferred from the invoked actor's output type.
  
  ```ts
  const fetchUser = createAsyncLogic({ run: async () => ({ name: 'David' }) });
  const fetchCount = createAsyncLogic({ run: async () => 42 });
  
  setup({
    actors: { fetchUser, fetchCount }
  }).createMachine({
    initial: 'loading',
    states: {
      loading: {
        invoke: {
          src: fetchUser,
          onDone: ({ event }) => {
            event.output.name; // string
            return { target: 'done' };
          }
        }
      },
      done: {}
    }
  });
  ```
  
  Note: when actors are registered, invoking *unregistered* inline logic now only supports the object/target forms of `onDone` (not the transition function form). Register the actor to get fully-typed function-form transitions.

## 6.0.0-alpha.36

### Minor Changes

- af31f22: Add `machineVersions().adaptEvents()` for adapting complete event histories
  between machine versions. Exact retained-version adapters infer source and
  target event types, while an async `'*'` adapter can handle unknown histories.
  
  ```ts
  const events = await versions.adaptEvents(storedEvents, {
    from: { id: 'checkout', version: '1' },
    to: '2',
    adapters: {
      '1': (events) => events.map(toV2Event)
    }
  });
  ```

## 6.0.0-alpha.35

### Patch Changes

- db0a16c: Reduce actor runtime memory usage and improve actor startup performance.

## 6.0.0-alpha.34

### Patch Changes

- faa0f19: Improve the performance and memory usage of pure transitions that only update machine context.

## 6.0.0-alpha.33

### Minor Changes

- 44aae13: Migrate persisted snapshots directly from `unknown` values with
  `machineVersions().migrateSnapshot()`. Exact version handlers are typed from
  retained machines, while `'*'` handles unversioned, unrecognized, or
  shape-detected snapshots. All migration handlers may be asynchronous.

  ```ts
  const versions = machineVersions([checkoutV1, checkoutV2]);
  const snapshot = await versions.migrateSnapshot(persisted, {
    to: "2",
    migrations: {
      "1": async (snapshot) => migrateV1(snapshot),
      "*": async (snapshot, source) => migrateUnknown(snapshot, source),
    },
  });
  ```

## 6.0.0-alpha.32

### Patch Changes

- e41f339: Improve state machine actor throughput for event bursts, child delivery, and compound and parallel machines.

## 6.0.0-alpha.31

### Patch Changes

- 085adc8: Reduce retained memory for idle actors and actor families.

## 6.0.0-alpha.30

### Minor Changes

- 5982c32: Custom clocks may now provide `now()` so scheduled and restored timers use the same time source:

  ```ts
  createActor(machine, {
    clock: {
      now: () => currentTime,
      setTimeout: (callback, delay) => schedule(callback, delay),
      clearTimeout: (handle) => cancel(handle),
    },
  });
  ```

### Patch Changes

- 67fddcf: Improve transition and actor runtime performance.

## 6.0.0-alpha.29

### Minor Changes

- 52f23be: Add opt-in runtime Standard Schema validation through `setup({ validator })`. The standard validator is available from the separate `xstate/validation` entrypoint:

  ```ts
  import { setup } from "xstate";
  import { standardSchemaValidator } from "xstate/validation";
  import { z } from "zod";

  const machine = setup({
    validator: standardSchemaValidator(),
    schemas: {
      events: {
        increment: z.object({ by: z.number() }),
      },
    },
  }).createMachine({});
  ```

  Validation covers machine input and incoming public events before calculation. It validates stable context, active state input and context contracts, final output, child slots, delayed raised-event timers, and emitted events before returning a completed macrostep. Validation asserts runtime values without applying schema transformations.

  Derived setups inherit validation unless they explicitly replace it or disable it with `validator: undefined`.

  The same validator can be installed on `createLogic()`, async, callback, and observable logic configurations. Those actors validate their existing input and output schema boundaries.

  Named action and guard parameters, immediate raised events, static meta and tags, persistence, restoration, and `snapshot.can()` are not validation boundaries in this initial release.

## 6.0.0-alpha.28

### Minor Changes

- cded0df: Add typed helpers for migrating persisted snapshots between retained machine versions.

  ```ts
  const versions = machineVersions([checkoutV1, checkoutV2]);
  const source = await versions.parseSnapshot(persisted);
  const snapshot = await migrateSnapshot(source, checkoutV2, {
    "1": (snapshot) => ({
      ...snapshot,
      context: { total: snapshot.context.count },
    }),
  });

  createActor(checkoutV2, { snapshot }).start();
  ```

  Existing unversioned snapshots can be assigned to an explicitly retained version
  before migration:

  ```ts
  const versions = machineVersions([checkoutV0, checkoutV1], {
    unversioned: "0",
  });
  ```

## 6.0.0-alpha.27

### Major Changes

- 7656e70: Require history states to declare a non-empty default target. Authored literal
  transition targets are now checked against the machine topology, and illegal
  SCXML multi-target configurations are rejected when the machine is created.

  Add a default target to every history state:

  ```ts
  createMachine({
    initial: "active",
    states: {
      active: {
        initial: "idle",
        states: {
          idle: {},
          history: {
            type: "history",
            target: "idle",
          },
        },
      },
    },
  });
  ```

## 6.0.0-alpha.26

### Patch Changes

- d46fbd2: Delayed transitions (`onTimeout` and `after`) and error transitions (`onError`) in machines created with `setup({ states })` now type the `context` patch against the **target** state's context schema, matching the behavior of `on:` transitions. Previously, a cross-state context patch that was valid at runtime failed to typecheck:

  ```ts
  const machine = setup({
    schemas: {
      context: z.object({ reason: z.union([z.literal("timeout"), z.null()]) }),
    },
    states: {
      running: { schemas: { context: z.object({ reason: z.null() }) } },
      expired: {
        schemas: { context: z.object({ reason: z.literal("timeout") }) },
      },
    },
  }).createMachine({
    context: { reason: null },
    initial: "running",
    states: {
      running: {
        timeout: 5000,
        // Previously a type error; now checked against `expired`'s context
        onTimeout: () => ({
          target: "expired",
          context: { reason: "timeout" as const },
        }),
      },
      expired: { type: "final" },
    },
  });
  ```

- d9d9e29: Per-state schemas declared in `setup({ states })` are now available on the compiled machine's state nodes via `machine.states.X.schemas`, so tooling (e.g. per-state snapshot validators) can be derived from the machine alone. Previously they were only accessible on the setup return value.

  ```ts
  import { setup, types } from "xstate";

  const machine = setup({
    states: {
      running: {
        schemas: { context: types<{ startedAt: number }>() },
      },
    },
  }).createMachine({
    initial: "running",
    states: {
      running: {},
    },
  });

  machine.states.running.schemas?.context; // the schema declared in setup
  ```

- 7da1486: Transition arrays are no longer accepted by the v6 `createMachine(...)` authoring API. Use a transition function to select among targets:

  ```ts
  createMachine({
    always: ({ context }) => {
      if (context.hour < 12) return { target: "morning" };
      return { target: "afternoon" };
    },
  });
  ```

  Serialized transition arrays remain supported by `createMachineFromConfig(...)`.

## 6.0.0-alpha.25

### Major Changes

- 8341eb3: Actor logic maps are named `actors` again. The aggregate `Implementations` type, `MachineImplementationsFrom` helper, and `machine.implementations` property are now `Sources`, `MachineSourcesFrom`, and `machine.sources`.

### Patch Changes

- 6dc0cbd: Actor `sessionId`s are now globally unique across actor systems.

## 6.0.0-alpha.24

### Patch Changes

- 1b5900a: Machine snapshots now remove a child after processing that child's matching done or error event. Terminal actor events include a `sessionId` so a delayed event from an older child incarnation cannot remove a replacement with the same actor ID.

  ```ts
  const child = snapshot.children.job;

  const [nextSnapshot] = transition(machine, snapshot, {
    type: "xstate.done.actor",
    actorId: "job",
    sessionId: child.sessionId,
    output: result,
  });

  nextSnapshot.children.job; // undefined
  ```

  Persisted child session identities and the actor ID allocator are restored across JSON round-trips. Restoring a persisted child whose registered actor source is unavailable now produces an error snapshot instead of silently omitting the child.

  ```ts
  // `persisted` contains a child whose registered source is not provided.
  const restored = createActor(machineWithoutChildSource, {
    snapshot: persisted,
  });

  restored.getSnapshot().status; // 'error'
  ```

  Internal actor, state-completion, delayed, and timeout events now use stable category types. Their identity is carried in event payload fields and can be selected with `matches`:

  ```ts
  const machine = createMachine({
    // ...
    on: {
      "xstate.done.actor": {
        matches: { actorId: "job" },
        target: "complete",
      },
    },
  });

  // Generated events use payload identity:
  // { type: 'xstate.done.actor', actorId: 'job', sessionId, output }
  // { type: 'xstate.done.state', stateId, output }
  // { type: 'xstate.after', stateId, delay }
  // { type: 'xstate.timeout', stateId }
  // { type: 'xstate.timeout.actor', actorId, sessionId }
  ```

## 6.0.0-alpha.23

### Patch Changes

- 42ce5c6: Spawning registered actor logic from a machine context now preserves its actor source identity when persisting and rehydrating the child.

  ```ts
  createMachine({
    actors: { child },
    context: ({ spawn, actors }) => {
      spawn(actors.child);
      return {};
    },
  });
  ```

## 6.0.0-alpha.22

### Major Changes

- 025b616: Pure transitions now return every effect needed to interpret actor logic in execution order. This includes actor spawning, starting and stopping, event delivery, emitted events, timers, custom effects, and actor termination. `createActor(...)` executes the same effects through the default actor system.

  Each effect exposes `exec(runtime?)`. Omitting the runtime uses the effect's XState actor system; supplying an `ActorSystemRuntime` delegates execution to a custom host. `executeEffects(...)` executes and awaits the effects sequentially:

  ```ts
  let [snapshot, effects] = machine.initialTransition(input);
  await executeEffects(effects, runtime);

  while (snapshot.status === "active") {
    const event = await dequeue();
    [snapshot, effects] = machine.transition(snapshot, event);
    await executeEffects(effects, runtime);
  }
  ```

  `ActorSystemRuntime` defines operations for spawning, starting, stopping and terminating actors; sending and emitting events; and scheduling or cancelling timers. No runtime or `actorScope` argument is required by `machine.initialTransition(...)`, `machine.transition(...)`, or `machine.restoreSnapshot(...)`.

  Leaving an invoking state emits `@xstate.stop` with the stopped actor and its ID. Stops are also exposed by `getMicrosteps(...)` and `getInitialMicrosteps(...)`. Effect ordering matches `createActor(...)`: exit actions run before timer cancellation and child stopping; reentry produces stop, spawn, then start; and terminal machines stop children before terminating.

  When logic first reaches `done` or `error`, it emits a final `@xstate.terminate` effect. Custom runtimes implement `terminateActor(actor, termination)` to publish the terminal result, close the actor, clean up its runtime resources, and notify its parent.

  Pending delayed deliveries are declared in `snapshot.timers`. A runtime schedules the timer ID and sends `{ type: 'xstate.timer', id }` to its source when due; XState then removes the timer and emits the actual raise or send effect. Runtime-specific deadlines and timer handles remain outside the snapshot.

  Hand-written actor logic and `createLogic(...)` now return executable effects from both initial and subsequent transitions. `ActorLogic.executeEffects` has been removed. `ActorLogic.start(snapshot, scope, options?)` receives `options.restored`, allowing logic to distinguish restoration from a fresh start.

## 6.0.0-alpha.21

### Minor Changes

- cb2af9b: Allow `setup({ states })` to declare schemas for only the states that need them. Other machine states use the machine's root context type.

  Transition context updates now use the root context as the fallback when the target state has no context schema, allowing narrowed states to transition back to wider states.

  ```ts
  const machine = setup({
    states: {
      complete: {
        schemas: { context: z.object({ result: z.string() }) },
      },
    },
  }).createMachine({
    initial: "planning",
    states: {
      planning: {},
      complete: {},
    },
  });
  ```

### Patch Changes

- d280d55: Final state `output` mappers now receive the state's `input`.

  ```ts
  LOAD: ({ event }) => ({
    target: 'done',
    input: { userId: event.userId }
  })

  // ...

  done: {
    type: 'final',
    output: ({ input }) => ({
      userId: input.userId
    })
  }
  ```

  Previously, `input` was unavailable in final `output` mappers. Now it is forwarded the same way as for `entry` / `exit` actions.

## 6.0.0-alpha.20

### Major Changes

- 401cbfd: Actor creation and startup are now separate effects in the array returned from `transition(...)` and `initialTransition(...)`. Creating an actor (`enq.spawn`, `enq.listen`, `enq.subscribeTo`, and `invoke`) emits a `@xstate.spawn` effect at the position where it was authored, while starting it is deferred to a `@xstate.start` effect appended to the end of the array. Listener/subscription starts run before child starts, each group in authored order.

  This fixes a timing issue where `enq.listen` and `enq.subscribeTo` could miss events emitted synchronously while their target actor was starting up. Because the listener/subscription is now started before its target, those early events are captured:

  ```ts
  entry: (_, enq) => {
    const child = enq.spawn(childLogic);
    // Now receives events emitted synchronously during child's startup
    enq.listen(child, "ready", () => ({ type: "CHILD_READY" }));
  };
  ```

  The fix holds both in the interpreter and for consumers that execute the effects array manually in order (for example serverless or manual executors).

  Other consequences:
  - Invoked actors now start after the state's entry actions have run, instead of before them.
  - A stopped actor can no longer be restarted with `.start()`, including the root actor — `actor.stop(); actor.start()` is now a no-op. As a result, an actor that is spawned and stopped within the same macrostep (or an invoke whose state is entered and exited within one macrostep) never starts.
  - For code inspecting the effects array: spawn metadata (`logic`, `src`, `input`) now lives on the `@xstate.spawn` effect, while `@xstate.start` carries only `{ actor, id }`.

### Patch Changes

- 376d885: State `input` attached to a state now survives `getPersistedSnapshot()` → restore. Previously the input was dropped on persistence, so a restored actor lost the input for its active states (read via `snapshot.getInputs()`).

  ```ts
  const machine = setup({
    states: {
      loading: {
        schemas: { input: z.object({ userId: z.string() }) },
      },
    },
  }).createMachine({
    initial: "idle",
    states: {
      idle: {
        on: { LOAD: { target: "loading", input: { userId: "u1" } } },
      },
      loading: {},
    },
  });

  const actor = createActor(machine).start();
  actor.send({ type: "LOAD" });

  const persisted = actor.getPersistedSnapshot();
  const restored = createActor(machine, { snapshot: persisted }).start();

  restored.getSnapshot().getInputs(); // { '(machine).loading': { userId: 'u1' } }
  ```

  The persisted snapshot only includes a `stateInputs` field when at least one active state has an input, so machines that don't use state input persist to an unchanged snapshot.

## 6.0.0-alpha.19

### Patch Changes

- 5649f6f: State input is now available in `on`, `after`, `timeout`, and `onTimeout` handlers (previously only `entry`/`exit` received it).

  ```ts
  const machine = setup({
    states: {
      active: {
        schemas: { input: z.object({ duration: z.number() }) },
      },
    },
  }).createMachine({
    initial: "idle",
    states: {
      idle: {
        on: {
          activate: ({ event }) => ({
            target: "active",
            input: { duration: event.duration },
          }),
        },
      },
      active: {
        timeout: ({ input }) => input.duration,
        onTimeout: ({ input }) => ({ target: "idle" }),
        after: {
          1000: ({ input }) => ({ target: "idle" }),
        },
        on: {
          ping: ({ input }, enq) => {},
        },
      },
    },
  });
  ```

## 6.0.0-alpha.18

### Major Changes

- 95a7aca: `extend(...)` now merges `actions` and `guards` schema maps instead of replacing the base setup schemas. Previously, only `events`, `emitted`, and `children` were merged.

  ```ts
  import { setup, types } from "xstate";

  const machine = setup({
    schemas: {
      actions: {
        track: { params: types<{ key: string }>() },
      },
      guards: {
        hasAccess: { params: types<{ role: string }>() },
      },
    },
  })
    .extend({
      schemas: {
        actions: {
          notify: { params: types<{ message: string }>() },
        },
        guards: {
          canReset: { params: types<{ reason: string }>() },
        },
      },
    })
    .createMachine({
      // Both base and extended actions/guards are available
      entry: ({ actions }, enq) => {
        enq(actions.track({ key: "init" }));
        enq(actions.notify({ message: "started" }));
      },
      on: {
        RESET: ({ guards }) => {
          if (
            guards.hasAccess({ role: "admin" }) &&
            guards.canReset({ reason: "manual" })
          ) {
            return { target: ".idle" };
          }
        },
      },
    });
  ```

### Minor Changes

- b3ef4e7: `setup(...)` now exposes the schemas defined in its configuration, making them accessible for external use.

  ```ts
  import { setup, types } from "xstate";

  const s = setup({
    schemas: {
      context: types<{ count: number }>(),
      events: {
        inc: types<{ by: number }>(),
      },
      emitted: {
        changed: types<{ value: number }>(),
      },
    },
  });

  s.schemas.context;
  s.schemas.events.inc;
  s.schemas.emitted.changed;
  ```

## 6.0.0-alpha.17

### Minor Changes

- d000747: Add `@xstate/codemod` and the `xstate migrate` command for migrating v5 sources to v6:

  ```sh
  npx xstate migrate "src/**/*.ts"
  # or preview without writing:
  npx xstate migrate "src/**/*.ts" --dry
  ```

  Automated transforms:
  - renames `interpret` → `createActor`, `Interpreter` → `Actor`, `fromCallback`/`fromObservable`/`fromEventObservable` → `createCallbackLogic`/`createObservableLogic`/`createEventObservableLogic`
  - wraps string transition targets into object form (`on: { EVT: 'a' }` → `on: { EVT: { target: 'a' } }`), including `after`, `always`, and invoke `onDone`/`onError`
  - converts `types: {} as {...}` to `schemas` with `types<T>()`, including inline event unions to the `schemas.events` map

  Usages that need structural rewrites (`assign`, `raise`, `sendTo`, `enqueueActions`, `fromPromise`, guard combinators, …) are detected and reported with file:line and a v6 replacement hint instead of being transformed.

### Patch Changes

- 4a74afb: Invoked actors now observe the latest parent snapshot when they start synchronously during a transition.
- aa9e5af: Populate `snapshot.output` from a reached top-level final state's `output` when no root machine `output` is defined.

  ```ts
  const machine = createMachine({
    initial: "working",
    states: {
      working: {
        on: { done: { target: "success" } },
      },
      success: {
        type: "final",
        output: { status: "ok" },
      },
    },
  });
  ```

  When both a top-level final state and the root machine define `output`, the final state output is passed to the root output mapper as `output`.

- d000747: Pure transition functions (`initialTransition`, `transition`, and the deprecated `getInitialSnapshot`/`getNextSnapshot`) no longer run the logic's initialization twice. Previously the internal inert actor scope eagerly computed an initial snapshot, so init-time side effects such as `context` factories executed once extra with `undefined` input.
- d000747: Parallel-state transitions no longer disturb sibling regions:
  - A transition targeting a state inside one region no longer exits and resets sibling regions (#5214). Its domain narrows to the region that contains all of its targets:

    ```ts
    const machine = createMachine({
      id: "p",
      type: "parallel",
      on: {
        ARCHIVE: { target: "#p.phase.archive" },
      },
      states: {
        phase: { initial: "inquiry", states: { inquiry: {}, archive: {} } },
        mode: { initial: "new", states: { new: {}, edit: {} } },
      },
    });
    // sending ARCHIVE now leaves `mode` in its current state
    ```

  - A cross-region transition (source in one region, target in another) now only exits the region containing its targets. The source region and other sibling regions stay in their current states:

    ```ts
    // from Operation.Waiting:
    on: {
      TOGGLE_MODE: {
        target: "#Demo";
      } // in the Mode region
    }
    // sending TOGGLE_MODE enters Mode.Demo without exiting Operation
    ```

    Use `reenter: true` to opt into exiting the full transition domain.

  - A `reenter: true` transition contained within one region exits and reenters only that region — sibling regions no longer re-run their entry actions (#5162).
  - A transition sourced in a `final` state now yields to a conflicting transition from a live sibling region instead of preempting it, so a done region no longer swallows events its siblings can still handle (#4793).

## 6.0.0-alpha.16

### Minor Changes

- e410f24: Add state-level `onError` transitions for handling `xstate.error.*` events.

  State `onError` catches actor, execution, and communication errors while the state is active. The caught error is available on `event.error`.

  ```ts
  const machine = createMachine({
    initial: "active",
    states: {
      active: {
        onError: ({ event }) => ({
          target: "failed",
          context: {
            message:
              event.error instanceof Error
                ? event.error.message
                : String(event.error),
          },
        }),
      },
      failed: {},
    },
  });
  ```

### Patch Changes

- f6edec7: Allow machines with no external events to be used anywhere `AnyActorLogic` or `AnyStateMachine` is expected.

  ```ts
  const machine = setup({
    schemas: {
      events: {},
    },
  }).createMachine({});

  const logic: AnyActorLogic = machine;
  const anyMachine: AnyStateMachine = machine;
  ```

  Machines with empty event schemas still reject external events sent to their actors.

## 6.0.0-alpha.15

### Patch Changes

- 37d3254: Setup-bound invoke transition callbacks now validate target state context requirements for `onDone`, `onError`, `onSnapshot`, and `onTimeout`. `onDone` also infers output from the invoked actor logic.

  ```ts
  import { createAsyncLogic, setup } from "xstate";
  import { z } from "zod";

  const machine = setup({
    actors: {
      loadUser: createAsyncLogic({
        run: async () => ({ name: "Ada" }),
      }),
    },
    states: {
      loading: {},
      success: {
        schemas: {
          context: z.object({
            user: z.object({ name: z.string() }),
          }),
        },
      },
    },
  }).createMachine({
    context: {},
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: "loadUser",
          // Type-safe return value for invoke callbacks
          onDone: ({ event }) => ({
            target: "success",
            context: { user: event.output },
          }),
        },
      },
      success: {},
    },
  });
  ```

## 6.0.0-alpha.14

### Minor Changes

- c0c21d0: Add a path-bound overload to `setup(...).createStateConfig(path, config)`.

  When a state declares its own input schema, the anonymous `createStateConfig(config)` form types `input` as a broad union across all states. This makes the resulting config incompatible with the specific state it's meant for — assigning it inside `createMachine` produces a type error because the input types don't match.

  The new `createStateConfig(path, config)` overload binds the config to a specific setup-declared state by dotted path (e.g. `'loading'` or `'parent.child'`). The addressed state's own input schema is used inside `entry`/`exit` args, and bare transition targets are validated against the state's siblings.

  ```ts
  const s = setup({
    states: {
      idle: {},
      active: {
        schemas: { input: z.object({ userId: z.string() }) }
      }
    }
  });

  // Before: anonymous form — `input` is typed broadly, and assigning this
  // config to the `active` state in createMachine fails with a type error.
  const active = s.createStateConfig({
    entry: ({ input }) => {
      // input is not narrowed to { userId: string }
    }
  });

  // After: path-bound form — `input` is narrowed to `active`'s own schema.
  const active = s.createStateConfig('active', {
    entry: ({ input }) => {
      input.userId; // string
    }
  });

  // Works for nested states too:
  const child = s.createStateConfig('parent.child', { ... });
  ```

### Patch Changes

- 8e3cce6: Fix `snapshot.matches(...)` narrowing so repeated checks like `snapshot.matches('loaded') || snapshot.matches('failed')` compile correctly, and make `StateFrom<typeof machine>` preserve the machine's concrete state value.
- 0c2a6e5: Fix function-syntax transitions not passing `input` to target state entry actions.

  ```ts
  on: {
    FETCH: ({ context, event }) => ({
      target: "fetching",
      input: { url: event.url, token: context.authToken },
    });
  }
  ```

  Previously, `input` returned from function-syntax transitions was silently ignored. Now it is correctly forwarded to the target state's `entry` action.

## 6.0.0-alpha.13

### Minor Changes

- bdc54dd: Added `createFSM(...)` for flat, actor-compatible finite state machines.

  ```ts
  import { createActor, createFSM } from "xstate";

  const toggleLogic = createFSM({
    initial: "inactive",
    context: { count: 0 },
    states: {
      inactive: {
        on: {
          toggle: {
            target: "active",
            context: { count: 1 },
          },
        },
      },
      active: {
        on: {
          toggle: ({ context }, enq) => {
            enq(() => console.log("toggled"));

            return {
              target: "inactive",
              context: { count: context.count + 1 },
            };
          },
        },
      },
    },
  });

  const actor = createActor(toggleLogic).start();

  actor.send({ type: "toggle" });
  ```

  `createFSM(...)` supports XState-style object transitions, function transitions, `enq` actions, initial input, state `input`, entry actions, and exit actions. Plain string targets are intentionally not supported; use object targets such as `{ target: 'active' }`.

  Simple FSM transitions preserve immutable public snapshots while using structural sharing and a lighter transition path for common `{ target }`, `{ context }`, and `{ target, context }` transitions.

### Patch Changes

- e297115: Object transition configs now support dynamic context patches with a `context` mapper.

  ```ts
  onDone: {
    target: 'done',
    context: ({ context, output }) => ({
      answer: output,
      memory: [...context.memory, output]
    })
  }
  ```

## 6.0.0-alpha.12

### Patch Changes

- 4d9ba1c: Spawning a child with `enq.spawn(...)` from a transition function now creates and starts the child actor exactly once for the committed transition.

  ```ts
  const machine = createMachine({
    on: {
      spawn: (_, enq) => {
        enq.spawn(childMachine, { registryKey: "child" });
      },
    },
  });
  ```

- 6798cb1: `serializeMachine(...)` and `createMachineFromConfig(...)` now represent inline functions (guards, actions, transitions, delays, route functions) as `{ '@code': string, '@lang': 'ts' }`. Non-portable values such as actor logic, runtime schemas, class instances, symbols, and bigints are omitted from the serialized JSON.

  ```ts
  import { serializeMachine } from "xstate";

  serializeMachine(machine);
  // inline functions → { '@code': '() => true', '@lang': 'ts' }
  ```

  Type-only refinements: `void` and `undefined` are accepted as type-only schemas, async logic output is inferred from an input-only schema, actions/guards can be typed via `schemas`, and `trigger` is correctly typed on spawned actors.

## 6.0.0-alpha.11

### Patch Changes

- 57e8d85: Machines that declare `schemas.output` now type-check top-level final state
  `output` values against the machine output type.

  ```ts
  createMachine({
    schemas: {
      output: types<{ status: "ok" }>(),
    },
    initial: "done",
    states: {
      done: {
        type: "final",
        output: { status: "ok" },
      },
    },
    output: ({ event }) => event.output,
  });
  ```

## 6.0.0-alpha.10

### Patch Changes

- 86b43ea: Export setup system helper types used by public machine types.

  This avoids inferred machine types referring to internal declaration paths when
  `setup(...)` includes a typed system registry.

## 6.0.0-alpha.9

### Minor Changes

- 54205cc: Export setup helper types for libraries that return or decorate setup-bound objects while preserving native `setup(...).createMachine(...)` typing.

  ```ts
  import {
    setup,
    type AnySetupConfig,
    type SetupReturnFromConfig,
  } from "xstate";

  function decorateSetup<const TConfig extends AnySetupConfig>(
    config: TConfig,
  ): SetupReturnFromConfig<TConfig> & { extra: true } {
    const s = setup(config) as SetupReturnFromConfig<TConfig>;

    return Object.assign(s, { extra: true as const });
  }
  ```

### Patch Changes

- 54205cc: Empty Standard Schema event objects now infer as type-only events, so `{ type: 'SEND' }` is accepted for an empty `SEND` payload schema while non-empty schemas still require their payload fields.
- 54205cc: Registered invoke `onDone` callbacks now receive the invoked actor's output type, and `machine.provide({ actors })` accepts compatible actor sources with sound input/output variance.

## 6.0.0-alpha.8

### Patch Changes

- 667d1c7: Done transitions now receive `output` directly in callback arguments.

  ```ts
  invoke: {
    src: fetchUser,
    onDone: ({ output }) => {
      output.name;
    }
  }
  ```

  The direct `output` value is only provided for XState done events, such as
  `xstate.done.actor.*` and `xstate.done.state.*`.

## 6.0.0-alpha.7

### Major Changes

- 89895f9: Add `createSystem({ registry })` for declaring typed actor registry keys and creating actors in that system.

  Registry keys are assigned with `registryKey` on invokes, spawned actors, and root actors created from the system. Registry keys are checked against the declared registry when using `createSystem`.

  ```ts
  const system = createSystem({
    registry: {
      receiver: receiverLogic,
    },
  });

  const machine = system.setup().createMachine({
    invoke: {
      src: receiverLogic,
      registryKey: "receiver",
    },
  });

  const actor = system.createActor(machine).start();

  system.get("receiver")?.send({ type: "HELLO" });
  ```

### Patch Changes

- 89895f9: Static transition config objects may now include a shallow `context` patch.

  ```ts
  createMachine({
    context: { draftAnyway: false, count: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          DRAFT_ANYWAY: {
            target: "drafting",
            context: { draftAnyway: true },
          },
        },
      },
      drafting: {},
    },
  });
  ```

  The patch is shallow-merged with the current context, just like `context` returned from a transition function. Setup-typed machines still require any keys needed by the target state's narrowed context.

## 6.0.0-alpha.6

### Patch Changes

- ecd97db: State transition functions now type `enq` with the machine's events and emitted events.

  ```ts
  setup({
    schemas: {
      events: {
        go: types<{}>(),
      },
    },
  }).createMachine({
    states: {
      active: {
        on: {
          go: (_args, enq) => {
            enq.raise({ type: "go" });
          },
        },
      },
    },
  });
  ```

- 4b5b14f: Transition functions may now return only a target when the target state's context is compatible with the current context.

  ```ts
  setup({
    schemas: {
      context: types<{ count: number }>(),
      events: {
        next: types<{}>(),
      },
    },
  }).createMachine({
    context: { count: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          next: () => ({ target: "done" }),
        },
      },
      done: {},
    },
  });
  ```

## 6.0.0-alpha.5

### Major Changes

- 297f851: String target shorthand is no longer accepted for transition configs. Use the object form with `target` instead:

  ```ts
  createMachine({
    initial: "idle",
    states: {
      idle: {
        on: {
          start: { target: "active" },
        },
      },
      active: {},
    },
  });
  ```

## 6.0.0-alpha.4

### Major Changes

- c3f7a9d: Actor logic now returns effects from both regular and initial transitions.

  Hand-written actor logic should return `[snapshot, effects]` from `transition(...)` and provide `initialTransition(...)` for creating the initial `[snapshot, effects]` tuple. `getInitialSnapshot(...)` remains available for snapshot-only reads.

  ```ts
  const logic = {
    transition: (snapshot, event) => [snapshot, []],
    initialTransition: (input, _scope) => [
      {
        status: "active",
        output: undefined,
        error: undefined,
        input,
      },
      [],
    ],
    getInitialSnapshot: (scope, input) =>
      logic.initialTransition(input, scope)[0],
  };
  ```

  `transition(...)` and `initialTransition(...)` continue to return `[snapshot, actions]` for machine logic.

  `fromStore(...)` effects now run after the actor snapshot is committed, so effect callbacks read the updated snapshot from `enqueue.getSnapshot()`.

- 309b106: Add `schemas.children` for explicitly typing child actor refs by child ID. Declared child refs type `children.someId`, child snapshots, and invoke configs so `invoke: { id: 'someId', src }` must match the declared child actor contract.
- fa2bbf0: Built-in executable effects returned from `transition(...)` and `initialTransition(...)` are now easier to inspect declaratively.

  Use `isBuiltInExecutableAction(effect)` to narrow an executable effect to XState's built-in effect union, then switch on `effect.type` to access stable, named metadata fields:

  ```ts
  const [snapshot, effects] = initialTransition(machine);

  for (const effect of effects) {
    if (!isBuiltInExecutableAction(effect)) {
      continue;
    }

    switch (effect.type) {
      case "@xstate.start":
        effect.id;
        effect.logic;
        effect.src;
        effect.input;
        break;

      case "@xstate.sendTo":
        effect.target;
        effect.event;
        effect.delay;
        break;

      case "@xstate.raise":
        effect.event;
        effect.delay;
        break;
    }
  }
  ```

  The built-in stop effect is now exposed as `@xstate.stop`, matching `@xstate.start`.

## 6.0.0-alpha.3

### Minor Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`0a883ad`](https://github.com/statelyai/xstate/commit/0a883ad8827f21faed58079179d51cd6ec662b55) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Expose `machine.schemas` as a public runtime-readable schema contract.

  ```ts
  const machine = createMachine({
    schemas: {
      context: z.object({ count: z.number() }),
      events: {
        inc: z.object({ by: z.number() }),
      },
    },
    context: { count: 0 },
  });

  machine.schemas?.events?.inc;
  ```

### Patch Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`d95287b`](https://github.com/statelyai/xstate/commit/d95287bc9a05cca56ff3c887c321e64721a137ed) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Serialize function implementations as portable code expressions.

  Functions in guards, actions, delays, and inline machine config now serialize as:

  ```ts
  { '@type': 'code', lang: 'ts', expr: '() => true' }
  ```

  Values that cannot be represented as code or JSON still serialize with explicit `$unserializable` markers.

## 6.0.0-alpha.2

### Patch Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`d6a537e`](https://github.com/statelyai/xstate/commit/d6a537eeb078be3256ac269102e28a8aad2f5403) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fixed a bug where an invoked actor's `input` (and a dynamic `src` function) received the context from _before_ the transition that entered the invoking state, rather than the updated context. Now, when a transition updates context and targets a state that invokes an actor, the actor's `input` sees the updated context — consistent with that state's `entry` actions.

  ```ts
  const machine = createMachine({
    context: { value: 0 },
    initial: "idle",
    states: {
      idle: {
        on: {
          start: () => ({ target: "active", context: { value: 100 } }),
        },
      },
      active: {
        invoke: {
          src: asyncLogic,
          // now receives { value: 100 } instead of { value: 0 }
          input: ({ context }) => ({ val: context.value }),
        },
      },
    },
  });
  ```

## 6.0.0-alpha.1

### Major Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Invoked and spawned actors are no longer started directly by `actor.start()`. They now start as part of the transition that creates them (via an internal deferred start action), the same way other entry effects run.

  The user-visible consequence: a child that fails synchronously while starting now surfaces that failure through the invoking state's `onError` transition instead of throwing out of `actor.start()`:

  ```ts
  const machine = createMachine({
    initial: "loading",
    states: {
      loading: {
        invoke: {
          src: createAsyncLogic({
            run: () => {
              throw new Error("boom"); // sync failure on start
            },
          }),
          onError: "failed",
        },
      },
      failed: {},
    },
  });

  const actor = createActor(machine).start(); // does not throw
  actor.getSnapshot().value; // 'failed'
  ```

  Restored (rehydrated) children that were active when a snapshot was persisted are still restarted on `actor.start()`, so persistence behavior is unchanged.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actions, guards, and transitions are now plain inline functions, and the v5 action/guard creators are removed.

  Removed exports: `assign`, `raise`, `sendTo`, `sendParent`, `forwardTo`, `emit`, `log`, `cancel`, `spawnChild`, `stop`, `stopChild`, `enqueueActions`, and the guard creators `and`, `or`, `not`, `stateIn`.

  Instead, a transition/action/guard is a function `(args, enq) => ...`:
  - Update context by **returning** a full `{ context }` patch (no more `assign`).
  - Perform side effects through the `enq` enqueue object: `enq.raise`, `enq.sendTo`, `enq.emit`, `enq.log`, `enq.cancel`, `enq.spawn`, `enq.stop`, plus `enq(fn, ...args)` for arbitrary effects.
  - Guards are just functions that return a boolean (or `undefined`/`false` to block).

  ```diff
  - import { assign, raise, sendTo, and, not } from 'xstate';

    const machine = createMachine({
      context: { count: 0 },
      on: {
  -     INC: {
  -       guard: and([not('isMax'), 'isReady']),
  -       actions: assign({ count: ({ context }) => context.count + 1 })
  -     }
  +     INC: ({ context, guards }) => {
  +       if (guards.isMax(context) || !guards.isReady(context)) return;
  +       return { context: { count: context.count + 1 } };
  +     }
      }
    });
  ```

  The `stateIn` guard is replaced by checking the snapshot directly — use `snapshot.matches(...)` inside a transition function:

  ```ts
  on: {
    CHECK: ({ self }) => {
      if (self.getSnapshot().matches({ b: "b2" })) {
        return { target: "a2" };
      }
    };
  }
  ```

  For matching by state **id** (the `'#id'` form, which `matches()` doesn't resolve), the exported `checkStateIn(snapshot, '#id')` helper is also available.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Remove the deprecated `interpret` function and `Interpreter` type. Use `createActor(...)` and `Actor` (or `ActorRefFrom<...>`) instead.

  ```diff
  - import { interpret, type Interpreter } from 'xstate';
  - const actor = interpret(machine);
  + import { createActor, type Actor } from 'xstate';
  + const actor = createActor(machine);
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `schemas` is now the way to type a machine, replacing v5's `types: {} as {...}`. Each `schemas` field accepts any [Standard Schema](https://standardschema.dev) (Zod, Valibot, …) for both type inference and (where supported) runtime validation, or `types<T>()` for types only.

  Notably, `schemas.events` is a **map** of event-type → payload schema, inferred into a discriminated union keyed by `type`:

  ```ts
  import { createMachine } from "xstate";
  import { z } from "zod";

  const machine = createMachine({
    schemas: {
      context: z.object({ count: z.number() }),
      events: {
        inc: z.object({ by: z.number() }),
        reset: z.object({}),
      },
      input: z.object({ start: z.number() }),
      output: z.object({ total: z.number() }),
      emitted: { changed: z.object({ count: z.number() }) },
      tags: z.union([z.literal("busy"), z.literal("idle")]),
      meta: z.object({ label: z.string() }),
    },
    context: ({ input }) => ({ count: input.start }),
    initial: "active",
    states: {
      active: {
        on: {
          inc: ({ context, event }) => ({
            context: { count: context.count + event.by },
          }),
        },
      },
    },
  });
  ```

  - `context` → context type (literal initial values are widened, so updates typecheck).
  - `events` → `{ type: 'inc'; by: number } | { type: 'reset' }`; payloads are typed on `event` in every transition/action/guard function.
  - `input` → typed `createActor(machine, { input })` and the `context` initializer argument.
  - `output` → typed `snapshot.output`.
  - `emitted` → typed `actor.on('changed', (ev) => ev.count)`.
  - `tags` → constrains `snapshot.hasTag(...)`.
  - `meta` → typed state `meta`.

  `actors`, `actions`, `guards`, and `delays` are top-level config keys (now inline functions), not `schemas` keys.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`96aee67`](https://github.com/statelyai/xstate/commit/96aee679d4bd8041eb25df6bda2d9eef2ab7169f) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Separate concrete actors from actor refs in public types. `ActorRef` now represents the consumer-facing contract for sending events, reading published snapshots, and listening to emitted events with `actorRef.on(...)`; concrete `Actor` instances provide lifecycle and runtime capabilities and still satisfy actor ref contracts.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `setup(...)` no longer registers implementations. It now takes only `{ schemas?, states? }` and returns `{ createMachine, createStateConfig, states }`.

  In v5, `setup({ schemas, actors, actions, guards, delays })` registered named implementations and returned action creators (`assign`, `sendTo`, `raise`, …). In v6, actions/guards/actors/delays are plain inline functions, so `setup` no longer accepts or returns them. Its job is now machine- and state-level typing: it validates state keys, `initial`, and transition `target`s against the declared `states`, and types per-state `input`/`context`.

  ```ts
  const { createMachine, createStateConfig } = setup({
    schemas: {
      context: types<{ count: number }>(),
      events: { INC: types<{ value: number }>() },
    },
    states: {
      idle: {},
      loading: { schemas: { input: z.object({ userId: z.string() }) } },
    },
  });
  ```

  `setup().createMachine()` merges setup `schemas` with config `schemas`. Bare `createMachine({ schemas })` infers the same machine-level types without the state-key checks.

### Minor Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `actor.trigger` — a typed event-sender proxy. `actor.trigger.EVENT(payload)` is shorthand for `actor.send({ type: 'EVENT', ...payload })`:

  ```ts
  actor.trigger.NEXT();
  actor.trigger.INC({ by: 5 });
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`021cc56`](https://github.com/statelyai/xstate/commit/021cc563e75d2e4d130c34e2d274565c2df6ec76) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Machine JSON revival now preserves more of the serialized machine definition, including delayed transitions, state timeouts, state tags, state output, invoke input, invoke completion transitions, invoke timeouts, and source maps passed to `createMachineFromConfig`.

  ```ts
  const machine = createMachineFromConfig(
    {
      initial: "loading",
      states: {
        loading: {
          invoke: {
            src: "loadUser",
            input: { userId: "42" },
            onDone: { target: "done" },
            timeout: 5000,
            onTimeout: { target: "timedOut" },
          },
        },
        done: {},
        timedOut: {},
      },
    },
    {
      actors: { loadUser },
    },
  );
  ```

  The migration codemod now reports manual review notes for known non-rename migrations such as `fromPromise(...)`, `return assign(...)`, object-form actions/guards, and legacy `types: {}` schema declarations.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `createLogic` and `createAsyncLogic` gain a durable-effect enqueue API on their `run` function's second argument (`enq`).
  - **`enq.effect(key?, fn)`** registers a side effect that runs once per key (an unnamed effect runs every transition) and is cleaned up when the actor stops.
  - **`enq.step(key, asyncFn)`** (async logic) is an `await`-able step whose result is memoized into the persisted snapshot under `snapshot.effects[key]`. A rehydrated actor replays `run` but skips steps that already completed, so long-running async logic is resumable across persistence.

  ```ts
  const logic = createAsyncLogic({
    run: async (_, enq) => {
      const user = await enq.step("fetchUser", () => fetchUser());
      const order = await enq.step("createOrder", () => createOrder(user.id));
      return order.id;
    },
  });

  // snapshot.effects.fetchUser === { status: 'done', output: { id: 1 } }
  ```

  A pending step can also be resolved externally by sending `{ type: 'xstate.logic.effect.resolve', key, output }`. The `LogicEnqueue`, `LogicEffect`, and `LogicEffectState` types are exported.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add timeouts and duration-string delays.
  - **State-level `timeout` / `onTimeout`** — declare a timeout on a state that transitions when the duration elapses (and is cancelled if the state is exited first):

    ```ts
    states: {
      waiting: {
        timeout: 1000,
        onTimeout: 'escalated'
      },
      escalated: {}
    }
    ```

  - **`createAsyncLogic` `timeout`** — async logic can time out; when it does, the run's `AbortSignal` is aborted and the actor errors with a `TimeoutError` (exported from `xstate`):

    ```ts
    const logic = createAsyncLogic({
      timeout: "10ms",
      run: ({ signal }) => fetch("/slow", { signal }),
    });
    ```

  - **Invoke-level `timeout` / `onTimeout`** — an invocation can race a timeout: if the invoked actor doesn't complete in time, the `onTimeout` transition is taken; if it settles first (or the state is exited), the timeout is cancelled. `timeout` accepts a number, a duration string, a referenced delay, or a function `({ context, event }) => duration`. Both state- and invoke-level `timeout` throw at construction if declared without a matching `onTimeout`.

    ```ts
    working: {
      invoke: {
        src: fetchReport,
        timeout: ({ context }) => context.slaMs,
        onTimeout: 'timedOut',
        onDone: 'done'
      }
    }
    ```

  - **Duration-string delays** — delays (including `after` and `timeout`) accept human-readable strings like `'10ms'` and `'5s'`, as well as ISO-8601 durations like `'PT2M'`, in addition to numbers:

    ```ts
    waiting: {
      after: {
        '5s': 'timedOut'
      }
    }
    ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`d9079cd`](https://github.com/statelyai/xstate/commit/d9079cd8586b4be4154dbfc296219b391f1cd85c) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Logic creators now accept Standard Schemas for type inference.

  `createLogic(...)` and `createAsyncLogic(...)` accept `schemas.input` and
  `schemas.output`:

  ```ts
  const loadUser = createAsyncLogic({
    schemas: {
      input: z.object({ userId: z.string() }),
      output: z.object({ name: z.string() }),
    },
    run: async ({ input }) => {
      input.userId; // string

      return {
        name: "David",
      };
    },
  });
  ```

  The schemas are type-only for now. Runtime validation will be added later as an opt-in behavior.

  `createCallbackLogic(...)`, `createObservableLogic(...)`, and `createEventObservableLogic(...)` also accept `schemas.input` with object-form config:

  ```ts
  const logic = createCallbackLogic({
    schemas: {
      input: z.object({ userId: z.string() }),
    },
    run: ({ input }) => {
      input.userId; // string
    },
  });
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `createStateConfig(...)` — author a standalone, fully-typed state node config (with `schemas`) that can be composed into a machine, mirroring how `setup(...).createMachine(...)` infers types.

  ```ts
  import { createStateConfig } from "xstate";

  const loading = createStateConfig({
    on: {
      RESOLVE: "success",
    },
  });
  ```

  This is the building block for authoring machines as plain data: a `createStateConfig` node is a typed, serializable config object you compose into a machine — useful for data-first / JSON-driven state machines (round-tripping with `serializeMachine`/`createMachineFromConfig`) while keeping per-state schema typing.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `enq.listen` and `enq.subscribeTo` for subscribing to other actors from inside transition/action functions.
  - **`enq.listen(ref, eventType, mapper)`** subscribes to events emitted by another actor (supports wildcards like `'data.*'`) and relays a mapped event back to the current actor.
  - **`enq.subscribeTo(ref, mappers)`** subscribes to another actor's snapshot/`done`/`error` (pass `{ snapshot, done, error }`, or a single function as snapshot shorthand). It also accepts an atom, in which case the mapper receives the atom's current value.

  Both return a stoppable child ref (`enq.stop(ref)`) and are torn down automatically when the parent stops. The underlying logic creators `createListenerLogic` and `createSubscriptionLogic` are exported.

  ```ts
  entry: (_, enq) => {
    const child = enq.spawn(childLogic, { id: "child" });
    enq.listen(child, "data.*", (ev) => ({ type: "DATA", value: ev.value }));
    enq.subscribeTo(child, {
      done: (output) => ({ type: "CHILD_DONE", output }),
    });
  };
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `internalEvents`: a list of event types that may be raised from within the machine (e.g. via `enq.raise(...)`) but are rejected when sent to the actor from the outside.

  ```ts
  const machine = createMachine({
    internalEvents: ["tick"] as const,
    initial: "idle",
    states: {
      idle: {
        on: {
          start: (_, enq) => {
            enq.raise({ type: "tick" }); // allowed internally
          },
          tick: "running",
        },
      },
      running: {},
    },
  });

  // actor.send({ type: 'tick' }) from outside is rejected
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`021cc56`](https://github.com/statelyai/xstate/commit/021cc563e75d2e4d130c34e2d274565c2df6ec76) Thanks [@davidkpiano](https://github.com/davidkpiano)! - State-level `schemas.context` now narrows context types for state actions, transition functions, and snapshots checked with `snapshot.matches(...)`.

  ```ts
  const machine = setup({
    states: {
      idle: {
        schemas: { context: z.object({ user: z.null() }) },
      },
      success: {
        schemas: { context: z.object({ user: z.string() }) },
      },
    },
  }).createMachine({
    schemas: {
      context: z.object({ user: z.string().nullable() }),
      events: {
        LOAD: z.object({}),
      },
    },
    initial: "idle",
    context: { user: null },
    states: {
      idle: {
        on: {
          LOAD: () => ({
            target: "success",
            context: { user: "Ada" },
          }),
        },
      },
      success: {
        entry: ({ context }) => {
          context.user; // string
        },
      },
    },
  });

  const actor = createActor(machine).start();
  const snapshot = actor.getSnapshot();

  if (snapshot.matches("success")) {
    snapshot.context.user; // string
  }
  ```

  State-level `schemas.input` is also supported: input supplied on a transition or `initial` (`{ target, input }`) is typed in that state's entry/exit and transition functions via `({ input })`, read from a snapshot with `snapshot.getInputs()` (keyed by state node id), and typed recursively for nested states.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`52970ea`](https://github.com/statelyai/xstate/commit/52970ea75489305fd7bf1223f9b413770cd6d925) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `choice` states — a state that immediately routes to a target via a resolver function, returning the first matching transition config.

  ```ts
  const machine = createMachine({
    context: { userStatus: "vip" },
    initial: "routing",
    states: {
      routing: {
        type: "choice",
        choice: ({ context }) => {
          if (context.userStatus === "vip") return { target: "vipFlow" };
          return { target: "standardFlow" };
        },
      },
      vipFlow: {},
      standardFlow: {},
    },
  });
  ```

  A choice state must declare a `choice` function and must resolve to a target, and may not declare `entry`/`exit`/`on`/`after`/`invoke` — these throw at construction.

## 6.0.0-alpha.0

### Major Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`54b0f8b`](https://github.com/statelyai/xstate/commit/54b0f8b22679721d567ca7e2b7074e86a41de6ef) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Remove the legacy `from*` actor logic creators in favor of the `create*Logic` names. These are same-signature renames (except `fromPromise`, removed earlier in favor of config-based `createAsyncLogic`):

  | Removed               | Use instead                              |
  | --------------------- | ---------------------------------------- |
  | `fromCallback`        | `createCallbackLogic` (same args)        |
  | `fromObservable`      | `createObservableLogic` (same args)      |
  | `fromEventObservable` | `createEventObservableLogic` (same args) |
  | `fromTransition`      | `createTransitionLogic` (same args)      |

  ```diff
  - import { fromCallback, fromTransition } from 'xstate';
  + import { createCallbackLogic, createTransitionLogic } from 'xstate';

  - const listener = fromCallback(({ sendBack, receive }) => { ... });
  + const listener = createCallbackLogic(({ sendBack, receive }) => { ... });

  - const counter = fromTransition((count, event) => count + 1, 0);
  + const counter = createTransitionLogic((count, event) => count + 1, 0);
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`8b309a1`](https://github.com/statelyai/xstate/commit/8b309a17415b4522a99a374753731471b8784dd5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Spawned actors, persistence, and machine-as-data fixes:
  - `enq.spawn(logic, { id })` now registers the child on `snapshot.children` (and `enq.stop(ref)` removes it), so spawned actors are observable via `children` and survive persistence — matching invoked actors:

    ```ts
    entry: (_, enq) => {
      enq.spawn(childLogic, { id: 'child' });
    },
    on: {
      ping: ({ children }, enq) => {
        enq.sendTo(children.child, { type: 'PING' });
      }
    }
    ```

  - Invoked actors registered by name keep their logical `src` (e.g. `'fetchUser'`) in persisted snapshots instead of a positional id, and rehydrated children are started again on `actor.start()`.
  - Machines are serializable again: `serializeMachine(machine)` returns the JSON-safe definition. Inline functions, actor logic, and runtime schemas appear as explicit `{ "$unserializable": ... }` markers. `createMachineFromConfig(json)` is also exported from `xstate` and round-trips losslessly with `serializeMachine`:

    ```ts
    import { createMachineFromConfig, serializeMachine } from "xstate";

    const revived = createMachineFromConfig(
      JSON.parse(JSON.stringify(serializeMachine(machine))),
    );
    ```

  - Type fixes: context inferred from a literal initial value is widened (`context: { count: 0 }` infers `{ count: number }`, so context updates typecheck); `invoke.input` accepts a static value (not just a function); `onDone` exposes `event.output`. The v6 config types are exported: `MachineConfig`, `StateNodeConfig`, `InvokeConfig`, `TransitionConfigOrTarget`, `MachineJSON`, and friends.

### Minor Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`6031736`](https://github.com/statelyai/xstate/commit/6031736fb13fee88439cdbbc329f7b23f7387a63) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The inspection protocol is now both **simpler (2 event types)** and **lossless**. Every facet the previous 6-event protocol carried is preserved, but with flat, always-present payloads so you never narrow on an absent field.
  - `@xstate.actor` — the single topology event, emitted once per actor (root and every spawned/invoked child). Carries `actorRef`, `parentRef`, `id`, `src`, and the initial `snapshot`, so the actor graph is drawable before any transitions occur. Actor _stop_ is derivable from `snapshot.status` on the final transition.
  - `@xstate.transition` — carries every transition facet: `event`, `snapshot`, `sourceRef`, `microsteps`, plus the executed `actions` and the events `sent` to other actors (each with `targetRef`/`targetId`, `event`, and `delay`/`id` for scheduled sends). These arrays are **always present** (empty, not absent), so you can read `event.actions` / `event.sent` / `event.microsteps` directly.

  The concrete event interfaces `ActorInspectionEvent` and `TransitionInspectionEvent` (and the `ActionRecord` / `SentRecord` payload types) are exported alongside the `InspectionEvent` union, which remains a discriminated union on `type`. This is a superset of what `@statelyai/inspect` consumes.

  Atoms can also be used directly with `enq.subscribeTo(atom, ...)`; the mapper receives the atom's current value. The new `isAtom(value)` helper is exported for atom detection.

  ```ts
  const actor = createActor(machine, {
    inspect: (ev) => {
      if (ev.type === "@xstate.actor") {
        // topology: ev.actorRef, ev.parentRef, ev.id, ev.src, ev.snapshot
      } else if (ev.type === "@xstate.transition") {
        ev.event; // the event that caused the transition
        ev.snapshot; // resulting snapshot
        ev.actions; // ActionRecord[] — executed actions (always present)
        ev.sent; // SentRecord[] — relayed/scheduled events (always present)
        ev.microsteps; // microstep transitions (always present)
      }
    },
  });
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`54b0f8b`](https://github.com/statelyai/xstate/commit/54b0f8b22679721d567ca7e2b7074e86a41de6ef) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Persistence hardening: pending timers, snapshot versioning, and route guard safety.
  - **Pending timers are explicit in machine snapshots.** Delayed transitions and sends are represented by deterministic declarations in `snapshot.timers`. Timer firing arrives at the source as `{ type: 'xstate.timer', id }`; consuming it removes the declaration and produces the real delivery effect.

    Reaching a final state or explicitly stopping a machine emits ordered cancellation effects for every remaining timer and clears those declarations. Persisted delayed sends preserve `self`, parent, and active-child relationships without rebinding a stopped actor to a replacement that happens to share its ID.

    ```ts
    const [snapshot] = machine.initialTransition(input);
    snapshot.timers;
    ```

    Snapshots contain no wall-clock timestamps or native timeout handles. The runtime owns that bookkeeping through `scheduleTimer(source, id, delay)` and `cancelTimer(source, id)`. A locally restored actor restarts each timer with its declared delay; durable runtimes can persist timing data separately.

    The previous `PendingEffect` type and `ActorOptions.timers` restore strategy are removed. Timing restoration policy now belongs to the runtime rather than the machine snapshot.

  - **Persisted snapshots are versioned.** `machine.version` is stamped onto persisted snapshots; restoring a snapshot whose version doesn't match throws unless the machine config provides a `migrate` function:

    ```ts
    const machine = createMachine({
      version: "2",
      migrate: (persisted, fromVersion) => ({
        ...persisted,
        version: "2",
        context: upgradeContext(persisted.context),
      }),
      // ...
    });
    ```

  - **Routes are transition functions.** Consistent with `on`/`choice`, a route is now authored as a function that acts as its guard and resolver — returning `undefined`/`false` blocks the route; returning `true` or a config object (optionally with a `context` update and `input`/`reenter`/`meta`) allows it:

    ```ts
    profile: {
      id: 'profile',
      route: ({ context, guards }) => {
        if (!guards.isLoggedIn(context)) return;
        return { context: { ...context, visits: context.visits + 1 } };
      }
    }
    ```

    The object form (without `guard`) remains for static routes; object-form `guard` references (strings) are only produced by the JSON layer (`createMachineFromConfig`) and now fail loudly when unimplemented instead of silently allowing the route. Routes are also included in `serializeMachine(machine)` output.

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`d11c72d`](https://github.com/statelyai/xstate/commit/d11c72df0d83cfa5fc4445995b85e79a601c1c9e) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add atom APIs to XState and make actors readable by atoms.

  ```ts
  import { createActor, createAtom, fromTransition } from "xstate";

  const actor = createActor(
    fromTransition((count: number, event: { type: "inc" }) => count + 1, 0),
  ).start();

  const count = createAtom(() => actor.get().context);
  ```

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`46692e3`](https://github.com/statelyai/xstate/commit/46692e3c51ed6c830a01361ef74653949d5259d6) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `types<T>()` for type-only schemas — declare machine types without a runtime schema library.

  `schemas` fields accept any [Standard Schema](https://standardschema.dev) (Zod, Valibot, …) for runtime validation _and_ inference. When you only want types, `types<T>()` provides the inference with no runtime validation (it's a Standard Schema whose validation is the identity function):

  ```ts
  import { createMachine, types } from "xstate";

  const machine = createMachine({
    schemas: {
      context: types<{ count: number }>(),
      events: {
        inc: types<{ by: number }>(),
        reset: types<{}>(),
      },
    },
    context: { count: 0 },
    initial: "active",
    states: {
      active: {
        on: {
          inc: ({ context, event }) => ({
            context: { count: context.count + event.by },
          }),
        },
      },
    },
  });
  ```

  This is the v6 replacement for v5's `types: {} as { ... }` — same "types only, no runtime cost" intent, now living in `schemas` alongside real schemas. `isTypeSchema(value)` is also exported.

### Patch Changes

- [#5543](https://github.com/statelyai/xstate/pull/5543) [`8b309a1`](https://github.com/statelyai/xstate/commit/8b309a17415b4522a99a374753731471b8784dd5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Reduce bundle size: a minimal machine + actor now costs ~14.8 kB min+gzip (was ~16.8 kB), with no API changes.
  - Apps that don't use atoms no longer bundle the reactive system — actors notify subscribers directly, and atom↔actor reactivity (`createAtom(() => actor.get())`) is wired up lazily on first atom use.
  - Machine serialization (`machine.toJSON()`) and the internal listener/subscription actor logic are significantly smaller.
  - Long diagnostic error messages are now development-only; production builds throw the same errors with shorter messages.

## 5.33.5

### Patch Changes

- [#6007](https://github.com/statelyai/xstate/pull/6007) [`0887b81`](https://github.com/statelyai/xstate/commit/0887b81fe0660048cbdfcf657e03d4bbb9b2141a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The development error for persisting an inline spawned actor now explains how to register its logic in `setup({ actors: { player: playerMachine } })` and spawn it with `spawn('player', { id, input })`.

## 5.33.4

### Patch Changes

- [#5827](https://github.com/statelyai/xstate/pull/5827) [`9b3a88f`](https://github.com/statelyai/xstate/commit/9b3a88fa43f4be5433797acfba18f27c40494bd2) Thanks [@AlexRixten](https://github.com/AlexRixten)! - fix(core): fix `assertEvent` narrowing when the event type is behind a generic type parameter

  Previously, calling `assertEvent` inside a function whose event parameter was typed with a generic (e.g. `function f<TEvent extends SomeEventUnion>(event: TEvent)`) would compile, but every property access on `event` afterward would fail to type-check with a "Property does not exist" error. This is now fixed - `assertEvent` narrows generic event parameters the same way it narrows concrete ones, while still rejecting invalid event descriptors at compile time.

  `assertEvent` also keeps narrowing events whose `type` field is a union of literals (e.g. `{ type: 'a' | 'b'; value: string }`) when asserting one of those literals, for both concrete and generic event parameters.

  Partial wildcard descriptors now preserve the bare prefix event in the narrowed type, matching runtime behavior. For example, `assertEvent(event, 'FEEDBACK.*')` keeps both `FEEDBACK` and `FEEDBACK.GOOD`, so accessing a payload specific to `FEEDBACK.GOOD` requires further narrowing. This also applies to `ExtractEvent` and event types inferred for partial wildcard transitions.

## 5.33.3

### Patch Changes

- [#5792](https://github.com/statelyai/xstate/pull/5792) [`78431d6`](https://github.com/statelyai/xstate/commit/78431d69939969cf9355ec55439b53413bd404a1) Thanks [@saadkhantareen](https://github.com/saadkhantareen)! - Fixed child actors not being stopped when a machine errors because of an unhandled error from an invoked actor. The remaining invoked and spawned actors are now stopped (and their cleanup functions are called) before the machine settles in the error state, instead of being left running as orphans.

## 5.33.2

### Patch Changes

- [#5718](https://github.com/statelyai/xstate/pull/5718) [`015dc23`](https://github.com/statelyai/xstate/commit/015dc23d82fbb8f98e483281503cf97ea9974b2b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fixed metadata types in generic history values, snapshot nodes, and directed graph results. These containers now accept arbitrary state and transition metadata consistently with `AnyStateNode` and `AnyTransitionDefinition`, avoiding unsafe-type warnings when inspecting machines through generic APIs.

## 5.33.1

### Patch Changes

- [#5712](https://github.com/statelyai/xstate/pull/5712) [`8614c4d`](https://github.com/statelyai/xstate/commit/8614c4d4bfb6a5b7340acd33ca462d89b9527708) Thanks [@crishoj](https://github.com/crishoj)! - `AnyStateNode` and `AnyStateNodeDefinition` now widen the `TStateMeta` and `TTransitionMeta` parameters that were added to `StateNode` and `StateNodeDefinition` in 5.33.0. Those parameters default to `MetaObject`, while the nodes of an `AnyStateMachine` have them as `any`, so tooling that tracks `any` (such as `@typescript-eslint`'s `no-unsafe-argument` and `no-unsafe-return`) reported every node read off an untyped machine as unsafe:

  ```ts
  declare const machine: AnyStateMachine;

  // StateNode<any, any, any, any> passed to StateNode<any, any, MetaObject, MetaObject>
  takesStateNode(machine.root);
  ```

  `AnyTransitionDefinition` was widened along with the new parameters; these two were missed.

## 5.33.0

### Minor Changes

- [#5700](https://github.com/statelyai/xstate/pull/5700) [`6d8c317`](https://github.com/statelyai/xstate/commit/6d8c317cf6d35b30e498007cc11a22be4c439c25) Thanks [@davidkpiano](https://github.com/davidkpiano)! - State and transition metadata can now use separate types:

  ```ts
  const machine = setup({
    types: {
      meta: {} as { label: string },
      transitionMeta: {} as { trackingId: number }
    }
  }).createMachine({
    meta: { label: 'Root' },
    on: {
      NEXT: { meta: { trackingId: 42 } }
    }
  });
  ```

  When `transitionMeta` is omitted, `types.meta` continues to apply its type to
  both state and transition metadata.

## 5.32.6

### Patch Changes

- [#5678](https://github.com/statelyai/xstate/pull/5678) [`397b425`](https://github.com/statelyai/xstate/commit/397b42536f53b899e6914219ac829616d5100823) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Machine snapshots now retain their machine-specific methods when initialization fails, so methods such as `snapshot.matches(...)` remain available on error snapshots.

## 5.32.5

### Patch Changes

- [#5603](https://github.com/statelyai/xstate/pull/5603) [`345e04c`](https://github.com/statelyai/xstate/commit/345e04ce66963c2a5a2a879bb4928a1b179de7f6) Thanks [@xianjianlf2](https://github.com/xianjianlf2)! - Sending an event to a stopped actor no longer throws when the event contains unserializable data (e.g. circular references). Previously, the development-only warning that an event was sent to a stopped actor used `JSON.stringify` on the event, which could throw and mask the intended warning. The warning is now emitted safely regardless of the event's contents.

## 5.32.4

### Patch Changes

- [#5589](https://github.com/statelyai/xstate/pull/5589) [`e913eeb`](https://github.com/statelyai/xstate/commit/e913eebb655b55440b2971f791fbf079a0e5d7ad) Thanks [@spokodev](https://github.com/spokodev)! - Fixed a bug where targeting a history state that is a direct child of a `parallel` state would silently do nothing when that parallel state had not been visited yet and the history state had no default target. The machine now enters the parallel state's initial configuration, matching the behavior of history states inside compound states.

  ```ts
  const machine = createMachine({
    initial: "off",
    states: {
      off: { on: { GO: "on.hist" } },
      on: {
        type: "parallel",
        states: {
          regA: { initial: "a1", states: { a1: {}, a2: {} } },
          regB: { initial: "b1", states: { b1: {}, b2: {} } },
          hist: { type: "history", history: "deep" },
        },
      },
    },
  });

  const actor = createActor(machine).start();
  actor.send({ type: "GO" });
  actor.getSnapshot().value; // { on: { regA: 'a1', regB: 'b1' } }
  ```

## 5.32.3

### Patch Changes

- [#5575](https://github.com/statelyai/xstate/pull/5575) [`830db8b`](https://github.com/statelyai/xstate/commit/830db8b6b4ac81331bdcae44aa7ec522fa959960) Thanks [@JSap0914](https://github.com/JSap0914)! - Fixed `initialTransition` (and `transition`) throwing `"Actor with system ID '...' already exists"` when the machine contains an `invoke` with a `systemId`.

  **Root cause:** `createInertActorScope` used `createActor(logic)` internally, which eagerly ran `getInitialSnapshot` during construction and registered any `systemId`-carrying child actors in the system. When the caller then ran `getInitialSnapshot` (or `transition`) via the returned scope, the same system was reused, causing the duplicate-registration error.

  **Fix:** After creating the internal actor, `createInertActorScope` now replaces the actor's system reference with a freshly-created system. Child actors spawned by the subsequent caller-driven `getInitialSnapshot` / `transition` invocation therefore register into a clean system with no pre-existing entries.

  ```ts
  const machine = createMachine({
    initial: "idle",
    states: {
      idle: {
        invoke: {
          src: fromPromise(async () => 42),
          systemId: "myActor", // previously caused: "Actor with system ID 'myActor' already exists"
        },
      },
    },
  });

  // Now works correctly — returns [snapshot, actions] without throwing
  const [snapshot, actions] = initialTransition(machine);
  ```

- [#5585](https://github.com/statelyai/xstate/pull/5585) [`a551a2b`](https://github.com/statelyai/xstate/commit/a551a2b81fbbe05f8ffc5b3cdaea503d01ce477e) Thanks [@RubenFricke](https://github.com/RubenFricke)! - Add missing https:// protocol to the Stately Studio link in the README

## 5.32.2

### Patch Changes

- [#5548](https://github.com/statelyai/xstate/pull/5548) [`8a53531`](https://github.com/statelyai/xstate/commit/8a5353105522aaee7a4f7031136372edec327a79) Thanks [@JSap0914](https://github.com/JSap0914)! - fix(core): fall back to wildcard event descriptors when an exact descriptor's guard fails

  When a state has both an exact event descriptor (e.g. `"foo.bar"`) and a matching wildcard descriptor (e.g. `"foo.*"`), transitions from the exact descriptor are now tried first; if all their guards fail, matching wildcard descriptor transitions are tried as fallback. Previously, the presence of an exact match would prevent any wildcard fallback from being considered, leaving the machine in its current state when the exact descriptor's guard failed.

## 5.32.1

### Patch Changes

- [#5516](https://github.com/statelyai/xstate/pull/5516) [`41c0a5a`](https://github.com/statelyai/xstate/commit/41c0a5a2878713bde019c61099f9486fae2c70f8) Thanks [@joshuaellis](https://github.com/joshuaellis)! - fix(core): resolve children snapshot union pollution for typed invoke

## 5.32.0

### Minor Changes

- [#5512](https://github.com/statelyai/xstate/pull/5512) [`063416d`](https://github.com/statelyai/xstate/commit/063416db859581b91fd661ae1a89b75a37fffa69) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Export `InspectedTransitionEvent` from `xstate`.

## 5.31.1

### Patch Changes

- [#5525](https://github.com/statelyai/xstate/pull/5525) [`f79ea13`](https://github.com/statelyai/xstate/commit/f79ea13febe44956d309811a64b9b79f4f3d9295) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fixed route transition guards so named guards registered with `setup({ guards })` are resolved for `route.guard`.

  ```ts
  const machine = setup({
    guards: {
      isReady: ({ context }) => context.ready,
    },
  }).createMachine({
    states: {
      review: {
        id: "review",
        route: {
          guard: "isReady",
        },
      },
    },
  });
  ```

## 5.31.0

### Minor Changes

- [#5429](https://github.com/statelyai/xstate/pull/5429) [`9d9c1fe`](https://github.com/statelyai/xstate/commit/9d9c1fe9df43936aa6ab43a4694645a6966ace12) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `mapState(snapshot, mapper)` to map a snapshot to values based on active state(s).

  ```ts
  import { mapState } from "xstate";

  const results = mapState(snapshot, {
    states: {
      loading: { map: () => "Loading..." },
      success: { map: (snap) => snap.context.data },
      error: { map: (snap) => snap.context.error.message },
    },
  });

  console.log(results);
  // E.g. if snapshot.value === 'loading', then:
  // [
  //   { stateNode: { key: 'loading' }, result: 'Loading...' }
  // ]
  ```

- [#5430](https://github.com/statelyai/xstate/pull/5430) [`e543599`](https://github.com/statelyai/xstate/commit/e5435993b2dee17c0808c2997665df696865aebd) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `maxIterations` option to configure the maximum number of microsteps allowed before throwing an infinite loop error. The default is `Infinity` (no limit) to avoid breaking existing machines.

  You can configure it when creating a machine:

  ```ts
  const machine = createMachine({
    // ... machine config
    options: {
      maxIterations: 1000, // set a limit to enable infinite loop detection
    },
  });
  ```

## 5.30.0

### Minor Changes

- [#5493](https://github.com/statelyai/xstate/pull/5493) [`871857d`](https://github.com/statelyai/xstate/commit/871857d730b7c333728da2b17bc36844697e8f88) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add a `filterEvents` option to `xstate/graph` traversal helpers and
  `createTestModel(...)` to control which events should be explored from each
  state.

  This makes it possible to opt into enabled-only traversal for machine snapshots,
  such as when you only want to explore events that currently pass guards:

  ```ts
  import { createTestModel } from "xstate/graph";

  const model = createTestModel(machine);

  const paths = model.getSimplePaths({
    filterEvents: (state, event) => state.can(event),
  });
  ```

## 5.29.0

### Minor Changes

- [#5299](https://github.com/statelyai/xstate/pull/5299) [`ca8306f`](https://github.com/statelyai/xstate/commit/ca8306f865475fa0404c419730a24e3a5e392521) Thanks [@Uniqen](https://github.com/Uniqen)! - Add `actor.select(selector, equalityFn?)` method to derive a `Readable<TSelected>` from an actor's snapshot. The returned object has `.subscribe()` (only emits when the selected value changes, using `Object.is` by default) and `.get()` for synchronous access.

  ```ts
  const actor = createActor(machine);
  actor.start();

  const count = actor.select((snap) => snap.context.count);

  count.get(); // current value

  count.subscribe((value) => {
    console.log(value); // only fires when count changes
  });
  ```

## 5.28.0

### Minor Changes

- [#4184](https://github.com/statelyai/xstate/pull/4184) [`a741fe7`](https://github.com/statelyai/xstate/commit/a741fe75901d3c4f08314e7c6d888bcb37866c04) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added routable states. States with `route: {}` and an explicit `id` can be navigated to from anywhere via a single `{ type: 'xstate.route', to: '#id' }` event.

  ```ts
  const machine = setup({}).createMachine({
    id: "app",
    initial: "home",
    states: {
      home: { id: "home", route: {} },
      dashboard: {
        initial: "overview",
        states: {
          overview: { id: "overview", route: {} },
          settings: { id: "settings", route: {} },
        },
      },
    },
  });

  const actor = createActor(machine).start();

  // Route directly to deeply nested state from anywhere
  actor.send({ type: "xstate.route", to: "#settings" });
  ```

  Routes support guards for conditional navigation:

  ```ts
  settings: {
    id: 'settings',
    route: {
      guard: ({ context }) => context.role === 'admin'
    }
  }
  ```

### Patch Changes

- [#5464](https://github.com/statelyai/xstate/pull/5464) [`ad809a0`](https://github.com/statelyai/xstate/commit/ad809a0a7084f57a30a47aade90b83caa2eb65d9) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix: export types so setup() declaration emit works (fixes #5462)

## 5.27.0

### Minor Changes

- [#5457](https://github.com/statelyai/xstate/pull/5457) [`287b51e`](https://github.com/statelyai/xstate/commit/287b51eb80abc521f8c35fa73df177a0b9dfd3bc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `getInitialMicrosteps(…)` and `getMicrosteps(…)` functions that return an array of `[snapshot, actions]` tuples for each microstep in a transition.

  ```ts
  import { createMachine, getInitialMicrosteps, getMicrosteps } from "xstate";

  const machine = createMachine({
    initial: "a",
    states: {
      a: {
        entry: () => console.log("enter a"),
        on: {
          NEXT: "b",
        },
      },
      b: {
        entry: () => console.log("enter b"),
        always: "c",
      },
      c: {},
    },
  });

  // Get microsteps from initial transition
  const initialMicrosteps = getInitialMicrosteps(machine);
  // Returns: [
  //  [snapshotA, [entryActionA]]
  // ]

  // Get microsteps from a transition
  const microsteps = getMicrosteps(machine, initialMicrosteps[0][0], {
    type: "NEXT",
  });
  // Returns: [
  //  [snapshotB, [entryActionB]],
  //  [snapshotC, []]
  // ]

  // Each microstep is a tuple of [snapshot, actions]
  for (const [snapshot, actions] of microsteps) {
    console.log("State:", snapshot.value);
    console.log("Actions:", actions.length);
  }
  ```

## 5.26.0

### Minor Changes

- [#5406](https://github.com/statelyai/xstate/pull/5406) [`703c3a1`](https://github.com/statelyai/xstate/commit/703c3a109c824f2334ede31d8428e923d2727e6e) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `getNextTransitions(state)` utility to get all transitions available from current `state`.

  ```ts
  import { getNextTransitions } from "xstate";

  // ...

  const state = actor.getSnapshot();
  const transitions = getNextTransitions(state);

  transitions.forEach((t) => {
    console.log(`Event: ${t.eventType}, Source: ${t.source.key}`);
  });
  ```

## 5.25.1

### Patch Changes

- [#5440](https://github.com/statelyai/xstate/pull/5440) [`e36e299`](https://github.com/statelyai/xstate/commit/e36e299a319bc8d0f124f0435b30f095cbbd0ce6) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix `systemId` cleanup for nested children on `stopChild`

## 5.25.0

### Minor Changes

- [#5422](https://github.com/statelyai/xstate/pull/5422) [`329297b`](https://github.com/statelyai/xstate/commit/329297b3bf859668ed1dfc260c14e773a0413fd4) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add partial descriptor support to `assertEvent(…)`

  ```ts
  // Matches any event with a type that starts with `FEEDBACK.`
  assertEvent(event, "FEEDBACK.*");
  ```

### Patch Changes

- [#5420](https://github.com/statelyai/xstate/pull/5420) [`2eb8274`](https://github.com/statelyai/xstate/commit/2eb82745dbdf4ac8dfbcc3c426ed4d81c732844b) Thanks [@assertnotnull](https://github.com/assertnotnull)! - Fix a bug in Cordova when iterating an empty Map

## 5.24.0

### Minor Changes

- [#5371](https://github.com/statelyai/xstate/pull/5371) [`b8ec3b1`](https://github.com/statelyai/xstate/commit/b8ec3b153fbacae078c03cd07678271e0456679a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `setup.extend()` method to incrementally extend machine setup configurations with additional actions, guards, and delays. This enables composable and reusable machine setups where extended actions, guards, and delays can reference base actions, guards, and delays and support chaining multiple extensions:

  ```ts
  import { setup, not, and } from "xstate";

  const baseSetup = setup({
    guards: {
      isAuthenticated: () => true,
      hasPermission: () => false,
    },
  });

  const extendedSetup = baseSetup.extend({
    guards: {
      // Type-safe guard references
      isUnauthenticated: not("isAuthenticated"),
      canAccess: and(["isAuthenticated", "hasPermission"]),
    },
  });

  // Both base and extended guards are available
  extendedSetup.createMachine({
    on: {
      LOGIN: {
        guard: "isAuthenticated",
        target: "authenticated",
      },
      LOGOUT: {
        guard: "isUnauthenticated",
        target: "unauthenticated",
      },
    },
  });
  ```

## 5.23.0

### Minor Changes

- [#5387](https://github.com/statelyai/xstate/pull/5387) [`53dd7f1`](https://github.com/statelyai/xstate/commit/53dd7f1abe18f430d578072086e896ea8a22ee7f) Thanks [@farskid](https://github.com/farskid)! - Adds `system.getAll` that returns a record of running actors within the system by their system id

  ```ts
  const childMachine = createMachine({});
  const machine = createMachine({
    // ...
    invoke: [
      {
        src: childMachine,
        systemId: "test",
      },
    ],
  });
  const system = createActor(machine);

  system.getAll(); // { test: ActorRefFrom<typeof childMachine> }
  ```

## 5.22.1

### Patch Changes

- [#5379](https://github.com/statelyai/xstate/pull/5379) [`98f9ddd`](https://github.com/statelyai/xstate/commit/98f9ddde939320fb698ef382f6712a0753d55ca5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Make `actor.systemId` public:

  ```ts
  const actor = createActor(machine, { systemId: "test" });
  actor.systemId; // 'test'
  ```

- [#5380](https://github.com/statelyai/xstate/pull/5380) [`e7e5e44`](https://github.com/statelyai/xstate/commit/e7e5e44c3758eec4c1380bd604539406ad71115a) Thanks [@Nirajkashyap](https://github.com/Nirajkashyap)! - fix: remove 'eventType' from required fields in initialTransitionObject

## 5.22.0

### Minor Changes

- [#5367](https://github.com/statelyai/xstate/pull/5367) [`76c857e`](https://github.com/statelyai/xstate/commit/76c857e36f4ae3fae4b410759fb4f420bae31388) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add type-bound action helpers to `setup()`:
  - `createAction(fn)` – create type-safe custom actions
  - `setup().assign(...)`, `setup().sendTo(...)`, `setup().raise(...)`, `setup().log(...)`, `setup().cancel(...)`, `setup().stopChild(...)`, `setup().enqueueActions(...)`, `setup().emit(...)`, `setup().spawnChild(...)` – setup-scoped helpers that are fully typed to the setup's context/events/actors/guards/delays/emitted.

  These helpers return actions that are bound to the specific `setup()` they were created from and can be used directly in the machine produced by that setup.

  ```ts
  const machineSetup = setup({
    types: {} as {
      context: {
        count: number;
      };
      events: { type: "inc"; value: number } | { type: "TEST" };
      emitted: { type: "PING" };
    },
  });

  // Custom action
  const action = machineSetup.createAction(({ context, event }) => {
    console.log(context.count, event.value);
  });

  // Type-bound built-ins (no wrapper needed)
  const increment = machineSetup.assign({
    count: ({ context }) => context.count + 1,
  });
  const raiseTest = machineSetup.raise({ type: "TEST" });
  const ping = machineSetup.emit({ type: "PING" });
  const batch = machineSetup.enqueueActions(({ enqueue, check }) => {
    if (check(() => true)) {
      enqueue(increment);
    }
  });

  const machine = machineSetup.createMachine({
    context: { count: 0 },
    entry: [action, increment, raiseTest, ping, batch],
  });
  ```

## 5.21.0

### Minor Changes

- [#5364](https://github.com/statelyai/xstate/pull/5364) [`15e15b5`](https://github.com/statelyai/xstate/commit/15e15b5e38e2fb3c2bd67ae584aa4e019d12699c) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added `.createStateConfig(…)` to the setup API. This makes it possible to create state configs that are strongly typed and modular.

  ```ts
  const lightMachineSetup = setup({
    // ...
  });

  const green = lightMachineSetup.createStateConfig({
    //...
  });

  const yellow = lightMachineSetup.createStateConfig({
    //...
  });

  const red = lightMachineSetup.createStateConfig({
    //...
  });

  const machine = lightMachineSetup.createMachine({
    initial: "green",
    states: {
      green,
      yellow,
      red,
    },
  });
  ```

## 5.20.2

### Patch Changes

- [#5351](https://github.com/statelyai/xstate/pull/5351) [`71387ff`](https://github.com/statelyai/xstate/commit/71387ff0af86715fe233c33236fe6e6a8746e56f) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix: Emit callback errors no longer crash the actor

  ```ts
  actor.on("event", () => {
    // Will no longer crash the actor
    throw new Error("oops");
  });
  ```

## 5.20.1

### Patch Changes

- [#5315](https://github.com/statelyai/xstate/pull/5315) [`9a0ae82`](https://github.com/statelyai/xstate/commit/9a0ae82d460131d864be4deafeaffc18b42d3bda) Thanks [@sfc-gh-dperezalvarez](https://github.com/sfc-gh-dperezalvarez)! - Exported `InspectedActionEvent` type

## 5.20.0

### Minor Changes

- [#5287](https://github.com/statelyai/xstate/pull/5287) [`e07a7cd8462473188a0fb646a965e61be1ce6ae3`](https://github.com/statelyai/xstate/commit/e07a7cd8462473188a0fb646a965e61be1ce6ae3) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The graph and model-based testing utilities from @xstate/graph (and @xstate/test previously) were moved to the core `xstate` package.

  ```ts
  import { createMachine } from "xstate";
  import { getShortestPaths } from "xstate/graph";

  const machine = createMachine({
    // ...
  });

  const paths = getShortestPaths(machine, {
    fromState: "a",
    toState: "b",
  });
  ```

## 5.19.4

### Patch Changes

- [#5289](https://github.com/statelyai/xstate/pull/5289) [`479c74b83fa77c57c48f54cf0e9dcfab5fe6cae5`](https://github.com/statelyai/xstate/commit/479c74b83fa77c57c48f54cf0e9dcfab5fe6cae5) Thanks [@ebadyz](https://github.com/ebadyz)! - Removed outdated `context` parameter reference from `provide` method documentation.

## 5.19.3

### Patch Changes

- [#5269](https://github.com/statelyai/xstate/pull/5269) [`b453b2d72ba12d0fe46a995f9ccced8000fd0cc9`](https://github.com/statelyai/xstate/commit/b453b2d72ba12d0fe46a995f9ccced8000fd0cc9) Thanks [@chladog](https://github.com/chladog)! - Add proper history value persistence and restoration

## 5.19.2

### Patch Changes

- [#5170](https://github.com/statelyai/xstate/pull/5170) [`d99df1d8f4fe49145c9974465b65028bf19b365f`](https://github.com/statelyai/xstate/commit/d99df1d8f4fe49145c9974465b65028bf19b365f) Thanks [@Andarist](https://github.com/Andarist)! - Improved compatibility of inferred types in projects with `exactOptionalPropertyTypes` enabled

## 5.19.1

### Patch Changes

- [#5139](https://github.com/statelyai/xstate/pull/5139) [`bf6119a7310a878afbf4f5b01f5e24288f9a0f16`](https://github.com/statelyai/xstate/commit/bf6119a7310a878afbf4f5b01f5e24288f9a0f16) Thanks [@SandroMaglione](https://github.com/SandroMaglione)! - Make `spawn` input required when defined inside referenced actor:

  ```ts
  const childMachine = createMachine({
    types: { input: {} as { value: number } },
  });

  const machine = createMachine({
    types: {} as { context: { ref: ActorRefFrom<typeof childMachine> } },
    context: ({ spawn }) => ({
      ref: spawn(
        childMachine,
        // Input is now required!
        { input: { value: 42 } },
      ),
    }),
  });
  ```

## 5.19.0

### Minor Changes

- [#4954](https://github.com/statelyai/xstate/pull/4954) [`8c4b70652acaef2702f32435362e4755679a516d`](https://github.com/statelyai/xstate/commit/8c4b70652acaef2702f32435362e4755679a516d) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added a new `transition` function that takes an actor logic, a snapshot, and an event, and returns a tuple containing the next snapshot and the actions to execute. This function is a pure function and does not execute the actions itself. It can be used like this:

  ```ts
  import { transition } from "xstate";

  const [nextState, actions] = transition(actorLogic, currentState, event);
  // Execute actions as needed
  ```

  Added a new `initialTransition` function that takes an actor logic and an optional input, and returns a tuple containing the initial snapshot and the actions to execute from the initial transition. This function is also a pure function and does not execute the actions itself. It can be used like this:

  ```ts
  import { initialTransition } from "xstate";

  const [initialState, actions] = initialTransition(actorLogic, input);
  // Execute actions as needed
  ```

  These new functions provide a way to separate the calculation of the next snapshot and actions from the execution of those actions, allowing for more control and flexibility in the transition process.

## 5.18.2

### Patch Changes

- [#5079](https://github.com/statelyai/xstate/pull/5079) [`25963966c394fc904dc9b701a420b6e204ebe7f7`](https://github.com/statelyai/xstate/commit/25963966c394fc904dc9b701a420b6e204ebe7f7) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The inspection event interfaces now expect `ActorRefLike` instead of `AnyActorRef`

## 5.18.1

### Patch Changes

- [#5055](https://github.com/statelyai/xstate/pull/5055) [`ad38c35c37`](https://github.com/statelyai/xstate/commit/ad38c35c377d4ec5c97710fda12512abbe5f7140) Thanks [@SandroMaglione](https://github.com/SandroMaglione)! - Exported `RequiredActorOptionsKeys` type meant to be used by integration packages like `@xstate/react`

## 5.18.0

### Minor Changes

- [#5042](https://github.com/statelyai/xstate/pull/5042) [`54c9d9e6a4`](https://github.com/statelyai/xstate/commit/54c9d9e6a49ab8af8b58d700ed967536f9c06fb4) Thanks [@boneskull](https://github.com/boneskull)! - `waitFor()` now accepts a `{signal: AbortSignal}` in `WaitForOptions`

- [#5006](https://github.com/statelyai/xstate/pull/5006) [`1ab974547f`](https://github.com/statelyai/xstate/commit/1ab974547f2e1f1b656279f144f6b88a4419d87e) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The state value typings for setup state machine actors (`setup({}).createMachine({ ... })`) have been improved to represent the actual expected state values.

  ```ts
  const machine = setup({}).createMachine({
    initial: "green",
    states: {
      green: {},
      yellow: {},
      red: {
        initial: "walk",
        states: {
          walk: {},
          wait: {},
          stop: {},
        },
      },
      emergency: {
        type: "parallel",
        states: {
          main: {
            initial: "blinking",
            states: {
              blinking: {},
            },
          },
          cross: {
            initial: "blinking",
            states: {
              blinking: {},
            },
          },
        },
      },
    },
  });

  const actor = createActor(machine).start();

  const stateValue = actor.getSnapshot().value;

  if (stateValue === "green") {
    // ...
  } else if (stateValue === "yellow") {
    // ...
  } else if ("red" in stateValue) {
    stateValue;
    // {
    //   red: "walk" | "wait" | "stop";
    // }
  } else {
    stateValue;
    // {
    //   emergency: {
    //     main: "blinking";
    //     cross: "blinking";
    //   };
    // }
  }
  ```

### Patch Changes

- [#5054](https://github.com/statelyai/xstate/pull/5054) [`853f6daa0b`](https://github.com/statelyai/xstate/commit/853f6daa0b58bab6ea4153043f9efcfb18d18172) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `CallbackLogicFunction` type (previously `InvokeCallback`) is now exported. This is the callback function that you pass into `fromCallback(callbackLogicFn)` to create an actor from a callback function.

  ```ts
  import { type CallbackLogicFunction } from "xstate";

  // ...
  ```

## 5.17.4

### Patch Changes

- [#5039](https://github.com/statelyai/xstate/pull/5039) [`d6df8fb470`](https://github.com/statelyai/xstate/commit/d6df8fb470020a5798f27ed667432535a509712f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an inference issue that prevented `emit` used directly in `setup` (or bare `createMachine`) to benefit from `types.emitted` types.

## 5.17.3

### Patch Changes

- [#5034](https://github.com/statelyai/xstate/pull/5034) [`7bed484c38`](https://github.com/statelyai/xstate/commit/7bed484c38f8028416c93656372f1463c47fdd58) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix `EventFrom` and `ContextFrom` types

## 5.17.2

### Patch Changes

- [#5029](https://github.com/statelyai/xstate/pull/5029) [`88bd87ab41`](https://github.com/statelyai/xstate/commit/88bd87ab412f22fb251a6060f45ba3b6f39ac208) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Revert `ActorRefFrom` change

- [#5011](https://github.com/statelyai/xstate/pull/5011) [`a275d274de`](https://github.com/statelyai/xstate/commit/a275d274deb07ed17bb582e63d9428c5616067db) Thanks [@davidkpiano](https://github.com/davidkpiano)! - There is a new type helper: `ActorRefFromLogic<TLogic>`. This type is a stricter form of `ActorRefFrom<TLogic>` that only accepts actor logic types. See https://github.com/statelyai/xstate/issues/4997 for more details.

## 5.17.1

### Patch Changes

- [#5009](https://github.com/statelyai/xstate/pull/5009) [`51d4c4fc5`](https://github.com/statelyai/xstate/commit/51d4c4fc5bd303a00a554534956d8b994ea82e99) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The internal types for `StateMachine<...>` have been improved so that all type params are required, to prevent errors when using the types. This fixes weird issues like #5008.

## 5.17.0

### Minor Changes

- [#4979](https://github.com/statelyai/xstate/pull/4979) [`a0e9ebcef`](https://github.com/statelyai/xstate/commit/a0e9ebcef26552659ac6c2c785c138387eafc766) Thanks [@davidkpiano](https://github.com/davidkpiano)! - State IDs are now strongly typed as keys of `snapshot.getMeta()` for state machine actor snapshots.

  ```ts
  const machine = setup({
    // ...
  }).createMachine({
    id: "root",
    initial: "parentState",
    states: {
      parentState: {
        meta: {},
        initial: "childState",
        states: {
          childState: {
            meta: {},
          },
          stateWithId: {
            id: "state with id",
            meta: {},
          },
        },
      },
    },
  });

  const actor = createActor(machine);

  const metaValues = actor.getSnapshot().getMeta();

  // Auto-completed keys:
  metaValues.root;
  metaValues["root.parentState"];
  metaValues["root.parentState.childState"];
  metaValues["state with id"];

  // @ts-expect-error
  metaValues["root.parentState.stateWithId"];

  // @ts-expect-error
  metaValues["unknown state"];
  ```

### Patch Changes

- [#5002](https://github.com/statelyai/xstate/pull/5002) [`9877d548b`](https://github.com/statelyai/xstate/commit/9877d548b3cab1bbc5db4e3a51bbcf223868bd46) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix an issue where `clearTimeout(undefined)` was sometimes being called, which can cause errors for some clock implementations. See https://github.com/statelyai/xstate/issues/5001 for details.

## 5.16.0

### Minor Changes

- [#4996](https://github.com/statelyai/xstate/pull/4996) [`5be796cd2`](https://github.com/statelyai/xstate/commit/5be796cd252f024ed29a589d1f2d6c8e626167db) Thanks [@ronvoluted](https://github.com/ronvoluted)! - The actor snapshot `status` type (`'active' | 'done' | 'error' | 'stopped'`) is now exposed as `SnapshotStatus`

- [#4981](https://github.com/statelyai/xstate/pull/4981) [`c4ae156b2`](https://github.com/statelyai/xstate/commit/c4ae156b278779e898aeb8d86b089de2cf959683) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added `sendParent` to the `enqueueActions` feature. This allows users to enqueue actions that send events to the parent actor within the `enqueueActions` block.

  ```js
  import { createMachine, enqueueActions } from "xstate";

  const childMachine = createMachine({
    entry: enqueueActions(({ enqueue }) => {
      enqueue.sendParent({ type: "CHILD_READY" });
    }),
  });
  ```

## 5.15.0

### Minor Changes

- [#4976](https://github.com/statelyai/xstate/pull/4976) [`452bce71e`](https://github.com/statelyai/xstate/commit/452bce71e56fb28bfd85294b44138cf1bd5a9608) Thanks [@with-heart](https://github.com/with-heart)! - Added exports for actor logic-specific `ActorRef` types: `CallbackActorRef`, `ObservableActorRef`, `PromiseActorRef`, and `TransitionActorRef`.

  Each type represents `ActorRef` narrowed to the corresponding type of logic (the type of `self` within the actor's logic):
  - `CallbackActorRef`: actor created by [`fromCallback`](https://stately.ai/docs/actors#fromcallback)

    ```ts
    import { fromCallback, createActor } from "xstate";

    /** The events the actor receives. */
    type Event = { type: "someEvent" };
    /** The actor's input. */
    type Input = { name: string };

    /** Actor logic that logs whenever it receives an event of type `someEvent`. */
    const logic = fromCallback<Event, Input>(({ self, input, receive }) => {
      self;
      // ^? CallbackActorRef<Event, Input>

      receive((event) => {
        if (event.type === "someEvent") {
          console.log(`${input.name}: received "someEvent" event`);
          // logs 'myActor: received "someEvent" event'
        }
      });
    });

    const actor = createActor(logic, { input: { name: "myActor" } });
    //    ^? CallbackActorRef<Event, Input>
    ```

  - `ObservableActorRef`: actor created by [`fromObservable`](https://stately.ai/docs/actors#fromobservable) and [`fromEventObservable`](https://stately.ai/docs/actors#fromeventobservable)

    ```ts
    import { fromObservable, createActor } from "xstate";
    import { interval } from "rxjs";

    /** The type of the value observed by the actor's logic. */
    type Context = number;
    /** The actor's input. */
    type Input = { period?: number };

    /**
     * Actor logic that observes a number incremented every `input.period`
     * milliseconds (default: 1_000).
     */
    const logic = fromObservable<Context, Input>(({ input, self }) => {
      self;
      // ^? ObservableActorRef<Event, Input>

      return interval(input.period ?? 1_000);
    });

    const actor = createActor(logic, { input: { period: 2_000 } });
    //    ^? ObservableActorRef<Event, Input>
    ```

  - `PromiseActorRef`: actor created by [`fromPromise`](https://stately.ai/docs/actors#actors-as-promises)

    ```ts
    import { fromPromise, createActor } from "xstate";

    /** The actor's resolved output. */
    type Output = string;
    /** The actor's input. */
    type Input = { message: string };

    /** Actor logic that fetches the url of an image of a cat saying `input.message`. */
    const logic = fromPromise<Output, Input>(async ({ input, self }) => {
      self;
      // ^? PromiseActorRef<Output, Input>

      const data = await fetch(`https://cataas.com/cat/says/${input.message}`);
      const url = await data.json();
      return url;
    });

    const actor = createActor(logic, { input: { message: "hello world" } });
    //    ^? PromiseActorRef<Output, Input>
    ```

  - `TransitionActorRef`: actor created by [`fromTransition`](https://stately.ai/docs/actors#fromtransition)

    ```ts
    import { fromTransition, createActor, type AnyActorSystem } from "xstate";

    /** The actor's stored context. */
    type Context = {
      /** The current count. */
      count: number;
      /** The amount to increase `count` by. */
      step: number;
    };
    /** The events the actor receives. */
    type Event = { type: "increment" };
    /** The actor's input. */
    type Input = { step?: number };

    /**
     * Actor logic that increments `count` by `step` when it receives an event of
     * type `increment`.
     */
    const logic = fromTransition<Context, Event, AnyActorSystem, Input>(
      (state, event, actorScope) => {
        actorScope.self;
        //         ^? TransitionActorRef<Context, Event>

        if (event.type === "increment") {
          return {
            ...state,
            count: state.count + state.step,
          };
        }
        return state;
      },
      ({ input, self }) => {
        self;
        // ^? TransitionActorRef<Context, Event>

        return {
          count: 0,
          step: input.step ?? 1,
        };
      },
    );

    const actor = createActor(logic, { input: { step: 10 } });
    //    ^? TransitionActorRef<Context, Event>
    ```

- [#4949](https://github.com/statelyai/xstate/pull/4949) [`8aa4c2b90`](https://github.com/statelyai/xstate/commit/8aa4c2b90c6a07a4678202181420b5ddd33edacf) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The TypeGen-related types have been removed from XState, simplifying the internal types without affecting normal XState usage.

## 5.14.0

### Minor Changes

- [#4936](https://github.com/statelyai/xstate/pull/4936) [`c58b36dc3`](https://github.com/statelyai/xstate/commit/c58b36dc35991e20ba5d3c6e212e075f9b27f37d) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Inspecting an actor system via `actor.system.inspect(ev => …)` now accepts a function or observer, and returns a subscription:

  ```ts
  const actor = createActor(someMachine);

  const sub = actor.system.inspect((inspectionEvent) => {
    console.log(inspectionEvent);
  });

  // Inspection events will be logged
  actor.start();
  actor.send({ type: "anEvent" });

  // ...

  sub.unsubscribe();

  // Will no longer log inspection events
  actor.send({ type: "someEvent" });
  ```

- [#4942](https://github.com/statelyai/xstate/pull/4942) [`9caaa1f70`](https://github.com/statelyai/xstate/commit/9caaa1f7039f2f50096afd3885560dd40f6f17c0) Thanks [@boneskull](https://github.com/boneskull)! - `DoneActorEvent` and `ErrorActorEvent` now contain property `actorId`, which refers to the ID of the actor the event refers to.

- [#4935](https://github.com/statelyai/xstate/pull/4935) [`2ac08b700`](https://github.com/statelyai/xstate/commit/2ac08b70054e8c6699051b7fafa450af95f7e483) Thanks [@davidkpiano](https://github.com/davidkpiano)! - All actor logic creators now support [emitting events](https://stately.ai/docs/event-emitter):

  **Promise actors**

  ```ts
  const logic = fromPromise(async ({ emit }) => {
    // ...
    emit({
      type: "emitted",
      msg: "hello",
    });
    // ...
  });
  ```

  **Transition actors**

  ```ts
  const logic = fromTransition((state, event, { emit }) => {
    // ...
    emit({
      type: "emitted",
      msg: "hello",
    });
    // ...
    return state;
  }, {});
  ```

  **Observable actors**

  ```ts
  const logic = fromObservable(({ emit }) => {
    // ...

    emit({
      type: "emitted",
      msg: "hello",
    });

    // ...
  });
  ```

  **Callback actors**

  ```ts
  const logic = fromCallback(({ emit }) => {
    // ...
    emit({
      type: "emitted",
      msg: "hello",
    });
    // ...
  });
  ```

### Patch Changes

- [#4929](https://github.com/statelyai/xstate/pull/4929) [`417f35a11`](https://github.com/statelyai/xstate/commit/417f35a119d2d5a579927af4a971a41857836b4a) Thanks [@boneskull](https://github.com/boneskull)! - Expose type `UnknownActorRef` for use when calling `getSnapshot()` on an unknown `ActorRef`.

## 5.13.2

### Patch Changes

- [#4932](https://github.com/statelyai/xstate/pull/4932) [`71a7f8692`](https://github.com/statelyai/xstate/commit/71a7f8692beabfea97d1741098cf406e66cf4b0b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actors with emitted events should no longer cause type issues: https://github.com/statelyai/xstate/issues/4931

## 5.13.1

### Patch Changes

- [#4905](https://github.com/statelyai/xstate/pull/4905) [`dbeafeb25`](https://github.com/statelyai/xstate/commit/dbeafeb25eed63ee1d2b027f10bc63d9937ab073) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now use a wildcard to listen for _any_ emitted event from an actor:

  ```ts
  actor.on("*", (emitted) => {
    console.log(emitted); // Any emitted event
  });
  ```

## 5.13.0

### Minor Changes

- [#4832](https://github.com/statelyai/xstate/pull/4832) [`148d8fcef`](https://github.com/statelyai/xstate/commit/148d8fcef7f7467d05bbd427942a3668cb46afe7) Thanks [@cevr](https://github.com/cevr)! - `fromPromise` now passes a signal into its creator function.

  ```ts
  const logic = fromPromise(({ signal }) =>
    fetch("https://api.example.com", { signal }),
  );
  ```

  This will be called whenever the state transitions before the promise is resolved. This is useful for cancelling the promise if the state changes.

### Patch Changes

- [#4876](https://github.com/statelyai/xstate/pull/4876) [`3f6a73b56`](https://github.com/statelyai/xstate/commit/3f6a73b56cb82b43897bc9d583483e0256dbc05c) Thanks [@davidkpiano](https://github.com/davidkpiano)! - XState will now warn when calling built-in actions like `assign`, `sendTo`, `raise`, `emit`, etc. directly inside of a custom action. See https://stately.ai/docs/actions#built-in-actions for more details.

  ```ts
  const machine = createMachine({
    entry: () => {
      // Will warn:
      // "Custom actions should not call \`assign()\` directly, as it is not imperative. See https://stately.ai/docs/actions#built-in-actions for more details."
      assign({
        // ...
      });
    },
  });
  ```

## 5.12.0

### Minor Changes

- [#4863](https://github.com/statelyai/xstate/pull/4863) [`0696adc21`](https://github.com/statelyai/xstate/commit/0696adc21d2e4c0a48ee3a5b0a8321a43f0e0d30) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Meta objects for state nodes and transitions can now be specified in `setup({ types: … })`:

  ```ts
  const machine = setup({
    types: {
      meta: {} as {
        layout: string;
      },
    },
  }).createMachine({
    initial: "home",
    states: {
      home: {
        meta: {
          layout: "full",
        },
      },
    },
  });

  const actor = createActor(machine).start();

  actor.getSnapshot().getMeta().home;
  // => { layout: 'full' }
  // if in "home" state
  ```

## 5.11.0

### Minor Changes

- [#4806](https://github.com/statelyai/xstate/pull/4806) [`f4e0ec48c`](https://github.com/statelyai/xstate/commit/f4e0ec48cccbbe3e74de8a6a5b25eaa727512a83) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Inline actor logic is now permitted when named actors are present. Defining inline actors will no longer cause a TypeScript error:

  ```ts
  const machine = setup({
    actors: {
      existingActor: fromPromise(async () => {
        // ...
      }),
    },
  }).createMachine({
    invoke: {
      src: fromPromise(async () => {
        // Inline actor
      }),
      // ...
    },
  });
  ```

## 5.10.0

### Minor Changes

- [#4822](https://github.com/statelyai/xstate/pull/4822) [`f7f1fbbf3`](https://github.com/statelyai/xstate/commit/f7f1fbbf3d56af9fcffe6ef9a37ab5953a90ca72) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `clock` and `logger` specified in the `options` object of `createActor(logic, options)` will now propagate to all actors created within the same actor system.

  ```ts
  import { setup, log, createActor } from "xstate";

  const childMachine = setup({
    // ...
  }).createMachine({
    // ...
    // Uses custom logger from root actor
    entry: log("something"),
  });

  const parentMachine = setup({
    // ...
  }).createMachine({
    // ...
    invoke: {
      src: childMachine,
    },
  });

  const actor = createActor(parentMachine, {
    logger: (...args) => {
      // custom logger for args
    },
  });

  actor.start();
  ```

## 5.9.1

### Patch Changes

- [#4780](https://github.com/statelyai/xstate/pull/4780) [`567267ed2`](https://github.com/statelyai/xstate/commit/567267ed2db596375032aaf075fb682524423541) Thanks [@Andarist](https://github.com/Andarist)! - Add missing `emit` export

## 5.9.0

### Minor Changes

- [#4746](https://github.com/statelyai/xstate/pull/4746) [`b570ba20d`](https://github.com/statelyai/xstate/commit/b570ba20d7350819cbaf6740ff00a2bad5ffedfe) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The new `emit(…)` action creator emits events that can be received by listeners. Actors are now event emitters.

  ```ts
  import { emit } from "xstate";

  const machine = createMachine({
    // ...
    on: {
      something: {
        actions: emit({
          type: "emitted",
          some: "data",
        }),
      },
    },
    // ...
  });

  const actor = createActor(machine).start();

  actor.on("emitted", (event) => {
    console.log(event);
  });

  actor.send({ type: "something" });
  // logs:
  // {
  //   type: 'emitted',
  //   some: 'data'
  // }
  ```

- [#4777](https://github.com/statelyai/xstate/pull/4777) [`4abeed9df`](https://github.com/statelyai/xstate/commit/4abeed9dfbaa01d2c1f8f7278aa600086a8a8386) Thanks [@Andarist](https://github.com/Andarist)! - Added support for `params` to `enqueueActions`

## 5.8.2

### Patch Changes

- [#4772](https://github.com/statelyai/xstate/pull/4772) [`9a0120901`](https://github.com/statelyai/xstate/commit/9a01209015525ecfe15c672f51888ceff906a2c2) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a type issue that prevent `sendParent` to be accepted by `setup` when `delays` stayed not configured.

## 5.8.1

### Patch Changes

- [#4768](https://github.com/statelyai/xstate/pull/4768) [`4a29f8aab`](https://github.com/statelyai/xstate/commit/4a29f8aabc1d17f941d06a3def7739c2853091fc) Thanks [@Andarist](https://github.com/Andarist)! - Correctly use falsy outputs (instead of accidentally converting them to `undefined`).

## 5.8.0

### Minor Changes

- [#4750](https://github.com/statelyai/xstate/pull/4750) [`a9e3c086f`](https://github.com/statelyai/xstate/commit/a9e3c086f3922eed3d82a3fdf6e1db85a3de5260) Thanks [@Andarist](https://github.com/Andarist)! - Revamped `setup` and actions types to disallow usage of non-configured implementations

## 5.7.1

### Patch Changes

- [#4739](https://github.com/statelyai/xstate/pull/4739) [`15b7dd1f0`](https://github.com/statelyai/xstate/commit/15b7dd1f009036e4ab265c8702d9b9bd124aaadc) Thanks [@devanfarrell](https://github.com/devanfarrell)! - Removed `this` from machine snapshot methods to fix issues with accessing those methods from union of actors and their snapshots.

## 5.7.0

### Minor Changes

- [#4290](https://github.com/statelyai/xstate/pull/4290) [`7a8796f80`](https://github.com/statelyai/xstate/commit/7a8796f809bc8fa81927761474dbbce9ab4b30d3) Thanks [@davidkpiano](https://github.com/davidkpiano)! - An error will now be thrown if an incompatible state value is passed to `machine.resolveState({ value })`.

- [#4693](https://github.com/statelyai/xstate/pull/4693) [`11b6a1ae1`](https://github.com/statelyai/xstate/commit/11b6a1ae1397e5da2544f0bc233584f0aeb4d38b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now inspect microsteps (`@xstate.microstep`) and actions (`@xstate.action`):

  ```ts
  const machine = createMachine({
    initial: "a",
    states: {
      a: {
        on: {
          event: "b",
        },
      },
      b: {
        entry: "someAction",
        always: "c",
      },
      c: {},
    },
  });

  const actor = createActor(machine, {
    inspect: (inspEvent) => {
      if (inspEvent.type === "@xstate.microstep") {
        console.log(inspEvent.snapshot);
        // logs:
        // { value: 'a', … }
        // { value: 'b', … }
        // { value: 'c', … }

        console.log(inspEvent.event);
        // logs:
        // { type: 'event', … }
      } else if (inspEvent.type === "@xstate.action") {
        console.log(inspEvent.action);
        // logs:
        // { type: 'someAction', … }
      }
    },
  });

  actor.start();

  actor.send({ type: "event" });
  ```

## 5.6.2

### Patch Changes

- [#4731](https://github.com/statelyai/xstate/pull/4731) [`960cdcbcb`](https://github.com/statelyai/xstate/commit/960cdcbcb88eb565bba2f03f3eeceff6001576d9) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now import `getInitialSnapshot(…)` from `xstate` directly, which is useful for getting a mock of the initial snapshot when interacting with machines (or other actor logic) without `createActor(…)`:

  ```ts
  import { getInitialSnapshot } from "xstate";
  import { someMachine } from "./someMachine";

  // Returns the initial snapshot (state) of the machine
  const initialSnapshot = getInitialSnapshot(
    someMachine,
    { name: "Mateusz" }, // optional input
  );
  ```

## 5.6.1

### Patch Changes

- [#4728](https://github.com/statelyai/xstate/pull/4728) [`659efd5c1`](https://github.com/statelyai/xstate/commit/659efd5c14b69038b0c234255494c2fe5418fdea) Thanks [@Andarist](https://github.com/Andarist)! - Fixed compatibility issue of the internal type definitions with TypeScript 5.0

- [#4712](https://github.com/statelyai/xstate/pull/4712) [`2f1d36a9d`](https://github.com/statelyai/xstate/commit/2f1d36a9d949119bb93295362523de59acc039a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Ensure that `InteropObservable` and `InteropSubscribable` are present in the type definition file.

- [#4694](https://github.com/statelyai/xstate/pull/4694) [`0b6dff210`](https://github.com/statelyai/xstate/commit/0b6dff21069bb168b46c943653e445ff3daa5d63) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `UnknownMachineConfig` type

## 5.6.0

### Minor Changes

- [#4704](https://github.com/statelyai/xstate/pull/4704) [`78699aef6`](https://github.com/statelyai/xstate/commit/78699aef6f1a100ee06c4ea2250da15abffbace8) Thanks [@Andarist](https://github.com/Andarist)! - `createActor` will now error if the required `input` is not given to it.

- [#4688](https://github.com/statelyai/xstate/pull/4688) [`14902e17a`](https://github.com/statelyai/xstate/commit/14902e17a7d1d9030e99bc1d1ca289931bf8e581) Thanks [@Andarist](https://github.com/Andarist)! - The `schemas` property in `setup(...)` is now passed through to the resulting machine. This property is meant to be used with future developer tooling, and is typed as `unknown` for now.

### Patch Changes

- [#4706](https://github.com/statelyai/xstate/pull/4706) [`51b844230`](https://github.com/statelyai/xstate/commit/51b844230a26962c6ff351908eb08170567b629f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed compatibility with the upcoming TypeScript 5.4

## 5.5.2

### Patch Changes

- [#4685](https://github.com/statelyai/xstate/pull/4685) [`e43eab144`](https://github.com/statelyai/xstate/commit/e43eab14498356daf859d0f59d02820ec4e6a040) Thanks [@davidkpiano](https://github.com/davidkpiano)! - State IDs that have periods in them are now supported if those periods are escaped.

  The motivation is that external tools, such as [Stately Studio](https://stately.ai/studio), may allow users to enter any text into the state ID field. This change allows those tools to escape periods in state IDs, so that they don't conflict with the internal path-based state IDs.

  E.g. if a state ID of `"Loading..."` is entered into the state ID field, instead of crashing either the external tool and/or the XState state machine, it should be converted by the tool to `"Loading\\.\\.\\."`, and those periods will be ignored by XState.

## 5.5.1

### Patch Changes

- [#4667](https://github.com/statelyai/xstate/pull/4667) [`64ee3959c`](https://github.com/statelyai/xstate/commit/64ee3959c47f0dc02b0a15dc0e9bafb645c17ad1) Thanks [@Andarist](https://github.com/Andarist)! - Fixed compatibility with older versions of integration packages.

## 5.5.0

### Minor Changes

- [#4596](https://github.com/statelyai/xstate/pull/4596) [`6113a590a`](https://github.com/statelyai/xstate/commit/6113a590a6e16c22f3d3e288b825975032bdfd48) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Introduce `getNextSnapshot(...)`, which determines the next snapshot for the given `actorLogic` based on the given `snapshot` and `event`.

  If the `snapshot` is `undefined`, the initial snapshot of the `actorLogic` is used.

  ```ts
  import { getNextSnapshot } from "xstate";
  import { trafficLightMachine } from "./trafficLightMachine.ts";

  const nextSnapshot = getNextSnapshot(
    trafficLightMachine, // actor logic
    undefined, // snapshot (or initial state if undefined)
    { type: "TIMER" },
  ); // event object

  console.log(nextSnapshot.value);
  // => 'yellow'

  const nextSnapshot2 = getNextSnapshot(
    trafficLightMachine, // actor logic
    nextSnapshot, // snapshot
    { type: "TIMER" },
  ); // event object

  console.log(nextSnapshot2.value);
  // =>'red'
  ```

### Patch Changes

- [#4659](https://github.com/statelyai/xstate/pull/4659) [`1ae07f5bf`](https://github.com/statelyai/xstate/commit/1ae07f5bf5d5eeb26481ffad789afb4d107f70a4) Thanks [@Andarist](https://github.com/Andarist)! - Allow `event` in transitions to be narrowed down even when its `.type` is defined using a union.

## 5.4.1

### Patch Changes

- [#4600](https://github.com/statelyai/xstate/pull/4600) [`1f2ccb97c`](https://github.com/statelyai/xstate/commit/1f2ccb97ca00ff2d2ec1c9996f8205dbe656602b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Typegen-based types for detecting missing implementations have been removed internally.

## 5.4.0

### Minor Changes

- [#4616](https://github.com/statelyai/xstate/pull/4616) [`e8c0b15b2`](https://github.com/statelyai/xstate/commit/e8c0b15b2ed385b233c75d79def2a7e9fe99a597) Thanks [@Andarist](https://github.com/Andarist)! - `context` factories receive `self` now so you can immediately pass that as part of the input to spawned actors.

  ```ts
  setup({/* ... */}).createMachine({
    context: ({ spawn, self }) => {
      return {
        childRef: spawn("child", { input: { parent: self } }),
      };
    },
  });
  ```

## 5.3.1

### Patch Changes

- [#4597](https://github.com/statelyai/xstate/pull/4597) [`ae0b05f11`](https://github.com/statelyai/xstate/commit/ae0b05f11f1f1048e4f3ce8ae18aa2710e3e0272) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Update the argument object of `enqueueActions(...)` to include the `self` and `system` properties:

  ```ts
  // ...
  entry: enqueueActions(({ self, system }) => {
    // ...
  });
  ```

## 5.3.0

### Minor Changes

- [#4547](https://github.com/statelyai/xstate/pull/4547) [`8e8d2ba38`](https://github.com/statelyai/xstate/commit/8e8d2ba38e80dd2457285002559bc63261a08618) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Add `assertEvent(...)` to help provide strong typings for events that can't be easily inferred, such as events in `entry` and `exit` actions, or in `invoke.input`.

  The `assertEvent(event, 'someType')` function will _throw_ if the event is not the expected type. This ensures that the `event` is guaranteed to have that type, and assumes that the event object has the expected payload (naturally enforced by TypeScript).

  ```ts
  // ...
  entry: ({ event }) => {
    assertEvent(event, 'greet');
    // event is { type: 'greet'; message: string }

    assertEvent(event, ['greet', 'notify']);
    // event is { type: 'greet'; message: string }
    // or { type: 'notify'; message: string; level: 'info' | 'error' }
  },
  exit: ({ event }) => {
    assertEvent(event, 'doNothing');
    // event is { type: 'doNothing' }
  }
  ```

### Patch Changes

- [#4586](https://github.com/statelyai/xstate/pull/4586) [`97f1cbd5f`](https://github.com/statelyai/xstate/commit/97f1cbd5f3a0c4abc75d498e27b7465f18e23448) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with ancestors of the default history target that lie outside of the transition domain being incorrectly entered.

## 5.2.1

### Patch Changes

- [#4576](https://github.com/statelyai/xstate/pull/4576) [`677fb35b7`](https://github.com/statelyai/xstate/commit/677fb35b759bade51bd587037fb5edf6e6c066fd) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Update README.md

## 5.2.0

### Minor Changes

- [#4198](https://github.com/statelyai/xstate/pull/4198) [`ca58904ad`](https://github.com/statelyai/xstate/commit/ca58904ade8047ac9969838d2932b31846ac479c) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Introduce `toPromise(actor)`, which creates a promise from an `actor` that resolves with the actor snapshot's `output` when done, or rejects with the actor snapshot's `error` when it fails.

  ```ts
  import { createMachine, createActor, toPromise } from "xstate";

  const machine = createMachine({
    // ...
    states: {
      // ...
      done: { type: "final", output: 42 },
    },
  });

  const actor = createActor(machine);

  actor.start();

  const output = await toPromise(actor);

  console.log(output);
  // => 42
  ```

### Patch Changes

- [#4568](https://github.com/statelyai/xstate/pull/4568) [`a5c55fae2`](https://github.com/statelyai/xstate/commit/a5c55fae213119f83ccb4813c1cb7f028190086c) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `spawn` within `assign` not returning a narrowed down `ActorRef` type on TypeScrip 5.0

- [#4570](https://github.com/statelyai/xstate/pull/4570) [`c11127336`](https://github.com/statelyai/xstate/commit/c111273365361f68ddb12938baf2ffaddf79e423) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that caused a `complete` listener to be called instead of the `error` one when the actor was subscribed after being stopped.

## 5.1.0

### Minor Changes

- [#4497](https://github.com/statelyai/xstate/pull/4497) [`d7f220225`](https://github.com/statelyai/xstate/commit/d7f220225c34808a96383099e1f9bfd3abd13962) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Internal: abstract the scheduler for delayed events so that it is handled centrally by the `system`.

### Patch Changes

- [#4513](https://github.com/statelyai/xstate/pull/4513) [`80818017b`](https://github.com/statelyai/xstate/commit/80818017b23e4b6c8e40d0e64854f69ffc9f7307) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fix higher-level logic for state machine logic

## 5.0.2

### Patch Changes

- [#4552](https://github.com/statelyai/xstate/pull/4552) [`80b9afbae`](https://github.com/statelyai/xstate/commit/80b9afbaeb943cc1378c0c67631b207d402ab557) Thanks [@Andarist](https://github.com/Andarist)! - Fixed defining `actors` with `input` within `setup`.

## 5.0.1

### Patch Changes

- [#4551](https://github.com/statelyai/xstate/pull/4551) [`5041764b2`](https://github.com/statelyai/xstate/commit/5041764b2ca740bd0e355dd50f3c76e75ca55686) Thanks [@laurakalbag](https://github.com/laurakalbag)! - Flag that docs in this repo are deprecated in favour of docs at stately.ai/docs/xstate

## 5.0.0

### Major Changes

- d3d6149c7: If context types are specified in the machine config, the `context` property will now be required:

  ```ts
  // ❌ TS error
  createMachine({
    types: {} as {
      context: { count: number };
    },
    // Missing context property
  });

  // ✅ OK
  createMachine({
    types: {} as {
      context: { count: number };
    },
    context: {
      count: 0,
    },
  });
  ```

- d3d6149c7: - The third argument of `machine.transition(state, event)` has been removed. The `context` should always be given as part of the `state`.
  - There is a new method: `machine.microstep(snapshot, event)` which returns the resulting intermediate `MachineSnapshot` object that represents a single microstep being taken when transitioning from `snapshot` via the `event`. This is the `MachineSnapshot` that does not take into account transient transitions nor raised events, and is useful for debugging.
  - The `state.events` property has been removed from the `State` object
  - The `state.historyValue` property now more closely represents the original SCXML algorithm, and is a mapping of state node IDs to their historic descendent state nodes. This is used for resolving history states, and should be considered internal.
  - The `stateNode.isTransient` property is removed from `StateNode`.
  - The `.initial` property of a state node config object can now contain executable content (i.e., actions):

  ```js
  // ...
  initial: {
    target: 'someTarget',
    actions: [/* initial actions */]
  }
  ```

  - Assign actions (via `assign()`) will now be executed "in order", rather than automatically prioritized. They will be evaluated after previously defined actions are evaluated, and actions that read from `context` will have those intermediate values applied, rather than the final resolved value of all `assign()` actions taken, which was the previous behavior.

  This shouldn't change the behavior for most state machines. To maintain the previous behavior, ensure that `assign()` actions are defined before any other actions.

- d3d6149c7: An error will be thrown if an `initial` state key is not specified for compound state nodes. For example:

  ```js
  const lightMachine = createMachine({
    id: "light",
    initial: "green",
    states: {
      green: {},
      yellow: {},
      red: {
        // Forgotten initial state:
        // initial: 'walk',
        states: {
          walk: {},
          wait: {},
        },
      },
    },
  });
  ```

  You will get the error:

  ```
  No initial state specified for state node "#light.red". Try adding { initial: "walk" } to the state config.
  ```

- d3d6149c7: IDs for delayed events are no longer derived from event types so this won't work automatically:

  ```ts
  entry: raise({ type: "TIMER" }, { delay: 200 });
  exit: cancel("TIMER");
  ```

  Please use explicit IDs:

  ```ts
  entry: raise({ type: "TIMER" }, { delay: 200, id: "myTimer" });
  exit: cancel("myTimer");
  ```

- d3d6149c7: Removed `State#toStrings` method.
- d3d6149c7: The machine's `context` is now restricted to an `Record<string, any>`. This was the most common usage, but now the typings prevent `context` from being anything but an object:

  ```ts
  const machine = createMachine({
    // This will produce the TS error:
    // "Type 'string' is not assignable to type 'object | undefined'"
    context: "some string",
  });
  ```

  If `context` is `undefined`, it will now default to an empty object `{}`.

- d3d6149c7: Actors are now always part of a "system", which is a collection of actors that can communicate with each other. Systems are implicitly created, and can be used to get and set references to any actor in the system via the `systemId` prop:

  ```js
  const machine = createMachine({
    // ...
    invoke: {
      src: emailMachine,
      // Registers `emailMachine` as `emailer` on the system
      systemId: "emailer",
    },
  });
  ```

  ```js
  const machine = createMachine({
    // ...
    entry: assign({
      emailer: (ctx, ev, { spawn }) =>
        spawn(emailMachine, { systemId: "emailer" }),
    }),
  });
  ```

  Any invoked/spawned actor that is part of a system will be able to reference that actor:

  ```js
  const anotherMachine = createMachine({
    // ...
    entry: sendTo(
      (ctx, ev, { system }) => {
        return system.get("emailer");
      },
      { type: "SEND_EMAIL", subject: "Hello", body: "World" },
    ),
  });
  ```

  Each top-level `createActor(...)` call creates a separate implicit system. In this example example, `actor1` and `actor2` are part of different systems and are unrelated:

  ```js
  // Implicit system
  const actor1 = createActor(machine).start();

  // Another implicit system
  const actor2 = createActor(machine).start();
  ```

- d3d6149c7: `external` property on transitions has been renamed to `reenter`
- d3d6149c7: The `interpreter.onStop(...)` method has been removed. Use an observer instead via `actorRef.subscribe({ complete() { ... } })` instead.
- d3d6149c7: Removed `MachineSnapshot['nextEvents']`.
- d3d6149c7: Renamed `machine.withConfig(...)` to `machine.provide(...)`.
- d3d6149c7: Removed third parameter (context) from Machine's transition method. If you want to transition with a particular context value you should create appropriate `MachineSnapshot` using `machine.resolveState`. So instead of this - `machine.transition('green', { type: 'TIMER' }, { elapsed: 100 })`, you should do this - `machine.transition(machine.resolveState({ value: 'green', context: { elapsed: 100 } }), { type: 'TIMER' })`.
- d3d6149c7: Sending a string event to `actorRef.send('some string')` will now throw a proper error message.
- d3d6149c7: The `self` actor reference is now available in all action metas. This makes it easier to reference the "self" `ActorRef` so that actions such as `sendTo` can include it in the event payload:

  ```ts
  // Sender
  actions: sendTo('somewhere', (ctx, ev, { self }) => ({
    type: 'EVENT',
    ref: self
  })),

  // ...

  // Responder
  actions: sendTo((ctx, ev) => ev.ref, ...)
  ```

- d3d6149c7: `isState`/`isStateConfig` were replaced by `isMachineSnapshot`. Similarly, `AnyState` type was deprecated and it's replaced by `AnyMachineSnapshot` type.
- d3d6149c7: All actor snapshots now have a consistent, predictable shape containing these common properties:
  - `status`: `'active' | 'done' | 'error' | 'stopped'`
  - `output`: The output data of the actor when it has reached `status: 'done'`
  - `error`: The error thrown by the actor when it has reached `status: 'error'`
  - `context`: The context of the actor

  This makes it easier to work with actors in a consistent way, and to inspect their snapshots.

  ```ts
  const promiseActor = fromPromise(async () => {
    return 42;
  });

  // Previously number | undefined
  // Now a snapshot object with { status, output, error, context }
  const promiseActorSnapshot = promiseActor.getSnapshot();

  if (promiseActorSnapshot.status === "done") {
    console.log(promiseActorSnapshot.output); // 42
  }
  ```

- d3d6149c7: Restoring persisted state is now done by passing the state into the `snapshot: ...` property of the `createActor` options argument:

  ```diff
  -interpret(machine).start(state);
  +createActor(machine, { snapshot }).start();
  ```

  The persisted snapshot is obtained from an actor by calling `actor.getPersistedSnapshot()`:

  ```ts
  const actor = createActor(machine).start();

  const persistedSnapshot = actor.getPersistedSnapshot();

  // ...

  const restoredActor = createActor(machine, {
    snapshot: persistedSnapshot,
  }).start();
  ```

- d3d6149c7: - The `execute` option for an interpreted service has been removed. If you don't want to execute actions, it's recommended that you don't hardcode implementation details into the base `machine` that will be interpreted, and extend the machine's `options.actions` instead. By default, the interpreter will execute all actions according to SCXML semantics (immediately upon transition).
  - Dev tools integration has been simplified, and Redux dev tools support is no longer the default. It can be included from `xstate/devTools/redux`:

  ```js
  import { createActor } from "xstate";
  import { createReduxDevTools } from "xstate/devTools/redux";

  const service = createActor(someMachine, {
    devTools: createReduxDevTools({
      // Redux Dev Tools options
    }),
  });
  ```

  By default, dev tools are attached to the global `window.__xstate__` object:

  ```js
  const service = createActor(someMachine, {
    devTools: true, // attaches via window.__xstate__.register(service)
  });
  ```

  And creating your own custom dev tools adapter is a function that takes in the `actorRef`:

  ```js
  const myCustomDevTools = (actorRef) => {
    console.log("Got a actorRef!");

    actorRef.subscribe((state) => {
      // ...
    });
  };

  const actorRef = createActor(someMachine, {
    devTools: myCustomDevTools,
  });
  ```

  - These handlers have been removed, as they are redundant and can all be accomplished with `.onTransition(...)` and/or `.subscribe(...)`:
    - `actorRef.onEvent()`
    - `actorRef.onSend()`
    - `actorRef.onChange()`

  - The `actorRef.send(...)` method no longer returns the next state. It is a `void` function (fire-and-forget).
  - The `actorRef.sender(...)` method has been removed as redundant. Use `actorRef.send(...)` instead.

- d3d6149c7: The output data on final states is now specified as `.output` instead of `.data`:

  ```diff
  const machine = createMachine({
    // ...
    states: {
      // ...
      success: {
  -     data: { message: 'Success!' }
  +     output: { message: 'Success!' }
      }
    }
  })
  ```

- d3d6149c7: Support for getters as a transition target (instead of referencing state nodes by ID or relative key) has been removed.

  The `Machine()` and `createMachine()` factory functions no longer support passing in `context` as a third argument.

  The `context` property in the machine configuration no longer accepts a function for determining context (which was introduced in 4.7). This might change as the API becomes finalized.

  The `activities` property was removed from `State` objects, as activities are now part of `invoke` declarations.

  The state nodes will not show the machine's `version` on them - the `version` property is only available on the root machine node.

- d3d6149c7: The `in: ...` property for transitions is removed and replaced with guards. It is recommended to use `stateIn()` and `not(stateIn())` guard creators instead:

  ```diff
  + import { stateIn } from 'xstate/guards';

  // ...
  on: {
    SOME_EVENT: {
      target: 'somewhere',
  -   in: '#someState'
  +   guard: stateIn('#someState')
    }
  }
  // ...
  ```

- d3d6149c7: Removed `Actor['status']` from publicly available properties.
- d3d6149c7: All builtin action creators (`assign`, `sendTo`, etc) are now returning _functions_. They exact shape of those is considered an implementation detail of XState and users are meant to only pass around the returned values.
- d3d6149c7: Autoforwarding events is no longer supported and the `autoForward` property has been removed.

  Instead of autoforwarding, events should be explicitly sent to actors:

  ```diff
  invoke: {
    id: 'child',
    src: 'someSrc',
  - autoForward: true
  },
  // ...
  on: {
    // ...
  + EVENT_TO_FORWARD: {
  +   actions: sendTo('child', (_, event) => event)
  + }
  }
  ```

- d3d6149c7: The machine `.schema` property is now `.types`:

  ```ts
  const machine = createMachine({
    // schema: { ... }
    types: {} as {
      context: { ... };
      events: { ... };
      // ...
    }
  });
  ```

  And the `.tsTypes` property is now `.types.typegen`:

  ```ts
  const machine = createMachine({
    // tsTypes: { ... }
    types: {} as {
      typegen: {};
      context: { ... };
      events: { ... };
      // ...
    }
  });
  ```

- d3d6149c7: Returning promises when creating a callback actor doesn't work anymore. Only cleanup functions can be returned now (or `undefined`).
- d3d6149c7: There is now support for higher-level guards, which are guards that can compose other guards:
  - `and([guard1, guard2, /* ... */])` returns `true` if _all_ guards evaluate to truthy, otherwise `false`
  - `or([guard1, guard2, /* ... */])` returns `true` if _any_ guard evaluates to truthy, otherwise `false`
  - `not(guard1)` returns `true` if a single guard evaluates to `false`, otherwise `true`

  ```js
  import { and, or, not } from "xstate/guards";

  const someMachine = createMachine({
    // ...
    on: {
      EVENT: {
        target: "somewhere",
        guard: and([
          "stringGuard",
          or([{ type: "anotherGuard" }, not(() => false)]),
        ]),
      },
    },
  });
  ```

- d3d6149c7: The `.send(...)` method on `actorRef.send(...)` now requires the first argument (the event to send) to be an _object_; that is, either:
  - an event object (e.g. `{ type: 'someEvent' }`)
  - an SCXML event object.

  The second argument (payload) is no longer supported, and should instead be included within the object:

  ```diff
  -actorRef.send('SOME_EVENT')
  +actorRef.send({ type: 'SOME_EVENT' })

  -actorRef.send('EVENT', { some: 'payload' })
  +actorRef.send({ type: 'EVENT', some: 'payload' })
  ```

- d3d6149c7: Actions and guards that follow eventless transitions will now receive the event that triggered the transition instead of a "null" event (`{ type: '' }`), which no longer exists:

  ```js
  // ...
  states: {
    a: {
      on: {
        SOME_EVENT: 'b'
      }
    },
    b: {
      always: 'c'
    },
    c: {
      entry: [({ event }) => {
        // event.type is now "SOME_EVENT", not ""
      }]
    }
  }
  // ...
  ```

- d3d6149c7: You can now add a `systemId` to spawned actors to reference them anywhere in the system.

  ```ts
  const machine = createMachine({
    // ...
    context: ({ spawn }) => ({
      actorRef: spawn(
        createMachine({
          // ...
        }),
        { systemId: "actorRef" },
      ),
    }),
  });
  ```

- d3d6149c7: Reading the initial state from an actor via `actorRef.initialState` is removed. Use `actorRef.getSnapshot()` instead.
- d3d6149c7: `machine.initialState` has been removed, you can use `machine.getInitialState(...)` instead
- d3d6149c7: Target resolution improvements: targeting sibling nodes from the root is no longer valid, since the root node has no siblings:

  ```diff
  createMachine({
    id: 'direction',
    initial: 'left',
    states: {
      left: {},
      right: {}
    },
    on: {
  -   LEFT_CLICK: 'left',
  +   LEFT_CLICK: '.left'
    }
  });
  ```

- d3d6149c7: The `createActor(...)` function now accepts `input` in the second argument, which passes input data in the `"xstate.init"` event:

  ```js
  const greetMachine = createMachine({
    context: ({ input }) => ({
      greeting: `Hello ${input.name}!`,
    }),
    entry: (_, event) => {
      event.type; // 'xstate.init'
      event.input; // { name: 'David' }
    },
    // ...
  });

  const actor = createActor(greetMachine, {
    // Pass input data to the machine
    input: { name: "David" },
  }).start();
  ```

- d3d6149c7: Invoked actors can now be deeply persisted and restored. When the persisted state of an actor is obtained via `actorRef.getPersistedSnapshot()`, the states of all invoked actors are also persisted, if possible. This state can be restored by passing the persisted state into the `snapshot: ...` property of the `createActor` options argument:

  ```diff
  -createActor(machine).start(state);
  +createActor(machine, { snapshot }).start();
  ```

- d3d6149c7: Atomic and parallel states should no longer be reentered when the transition target doesn't escape them. You can get the reentering behavior by configuring `reenter: true` for the transition.
- d3d6149c7: Restored state will no longer contain actions, since they are assumed to have already been executed. Actions will not be replayed.

  If you want to replay actions when restoring state, it is recommended to use an event sourcing approach.

- d3d6149c7: The `in: '...'` transition property can now be replaced with `stateIn(...)` and `stateNotIn(...)` guards, imported from `xstate/guards`:

  ```diff
  import {
    createMachine,
  + stateIn
  } from 'xstate/guards';

  const machine = createMachine({
    // ...
    on: {
      SOME_EVENT: {
        target: 'anotherState',
  -     in: '#someState',
  +     cond: stateIn('#someState')
      }
    }
  })
  ```

  The `stateIn(...)` and `stateNotIn(...)` guards also can be used the same way as `snapshot.matches(...)`:

  ```js
  // ...
  SOME_EVENT: {
    target: 'anotherState',
    cond: stateNotIn({ red: 'stop' })
  }
  ```

  ***

  An error will now be thrown if the `assign(...)` action is executed when the `context` is `undefined`. Previously, there was only a warning.

  Error events raised by the machine will be _thrown_ if there are no error listeners registered on an actor via `actorRef.subscribe({ error: () => {} })`.

- d3d6149c7: Action/actor/delay/guard arguments are now consolidated into a single object argument. This is a breaking change for all of those things that are called with arguments.

  ```diff
  assign({
  - count: (context, event) => {
  + count: ({ context, event }) => {
      return context.count + event.value;
    }
  })
  ```

- d3d6149c7: Eventless transitions must now be specified in the `always: { ... }` object and not in the `on: { ... }` object:

  ```diff
  someState: {
    on: {
      // Will no longer work
  -   '': { target: 'anotherState' }
    },
  + always: { target: 'anotherState' }
  }
  ```

- d3d6149c7: Removed the ability to pass a string value directly to `invoke`. To migrate you should use the object version of `invoke`:

  ```diff
  -invoke: 'myActor'
  +invoke: { src: 'myActor' }
  ```

- d3d6149c7: `machine.transition(...)` and `machine.getInitialState(...)` require now an `actorScope` argument
- d3d6149c7: All events automatically generated by XState will now be prefixed by `xstate.`. Naming scheme changed slightly as well, for example `done.invoke.*` events became `xstate.done.actor.*` events.
- d3d6149c7: The `escalate()` action is removed. Just throw an error normally.
- d3d6149c7: The `actor.onTransition(...)` method has been removed in favor of `.subscribe(...)`

  ```diff
   const actor = interpret(machine)
  -  .onTransition(...)
  -  .start();
  +actor.subscribe(...);
  +actor.start();
  ```

- d3d6149c7: Observing an actor via `actorRef.subscribe(...)` no longer immediately receives the current snapshot. Instead, the current snapshot can be read from `actorRef.getSnapshot()`, and observers will receive snapshots only when a transition in the actor occurs.

  ```ts
  const actorRef = createActor(machine);
  actorRef.start();

  // Late subscription; will not receive the current snapshot
  actorRef.subscribe((state) => {
    // Only called when the actor transitions
    console.log(state);
  });

  // Instead, current snapshot can be read at any time
  console.log(actorRef.getSnapshot());
  ```

- d3d6149c7: Actors can no longer be stopped directly by calling ~~`actor.stop()`~~. They can only be stopped from its parent internally (which might happen when you use `stop` action or automatically when a machine leaves the invoking state). The root actor can still be stopped since it has no parent.
- d3d6149c7: The `matchState(...)` helper function is removed.
- d3d6149c7: Parameterized actions now require a `params` property:

  ```diff
  // ...
  entry: [
    {
      type: 'greet',
  -   message: 'Hello'
  +   params: { message: 'Hello' }
    }
  ]
  // ...
  ```

- d3d6149c7: The history resolution algorithm has been refactored to closely match the SCXML algorithm, which changes the shape of `state.historyValue` to map history state node IDs to their most recently resolved target state nodes.
- d3d6149c7: Custom action objects and guard objects are now expected to put extra parameters on the `params` property:

  ```diff
  actions: {
    type: 'sendMessage',
  - message: 'hello'
  + params: {
  +   message: 'hello'
  + }
  }
  guard: {
    type: 'exists',
  - prop: 'user'
  + params: {
  +   prop: 'user'
  + }
  }
  ```

- d3d6149c7: The `strict: true` option for machine config has been removed.
- d3d6149c7: Removed the ability to define delayed transitions using an array. Only object variant is supported now:

  ```ts
  createMachine({
    initial: "a",
    states: {
      a: {
        after: {
          10000: "b",
          noon: "c",
        },
      },
      // ...
    },
  });
  ```

- d3d6149c7: Removed `State['transitions']`.
- d3d6149c7: Removed the deprecated `send` action creator. Please use `sendTo` when sending events to other actors or `raise` when sending to itself.
- d3d6149c7: The `createEmptyActor()` function has been added to make it easier to create actors that do nothing ("empty" actors). This is useful for testing, or for some integrations such as `useActor(actor)` in `@xstate/react` that require an actor:

  ```jsx
  import { createEmptyActor } from "xstate";

  const SomeComponent = (props) => {
    // props.actor may be undefined
    const [state, send] = useActor(props.actor ?? createEmptyActor());

    // ...
  };
  ```

- d3d6149c7: `machine.transition` no longer accepts state values. You have to resolve the state value to a `State` before passing it to `machine.transition`
- d3d6149c7: Removed `deferEvents` from the actor options.
- d3d6149c7: The `state.history` property has been removed. This does not affect the machine "history" mechanism.

  Storing previous state should now be done explicitly:

  ```js
  let previousSnapshot;

  const actorRef = createActor(someMachine);
  actorRef.subscribe((snapshot) => {
    // previousSnapshot represents the last snapshot here

    // ...

    // update the previous snapshot at the end
    previousSnapshot = snapshot;
  });
  actorRef.start();
  ```

- d3d6149c7: All errors caught while executing the actor should now consistently include the error in its `snapshot.error` and should be reported to the closest `error` listener.
- d3d6149c7: You can now import the following from `xstate`:

  ```js
  import {
    // actions
    // sendTo (removed)
    pure,

    // interpret helpers
    waitFor,

    // actor functions
    fromPromise,
    fromObservable,
    fromCallback,
    fromEventObservable,
    fromTransition,

    // guard functions
    stateIn,
    not,
    and,
    or
  }
  ```

  The `send` action was removed from exports; use `sendTo(...)` or `raise(...)` instead.

- d3d6149c7: BREAKING: The `cond` property in transition config objects has been renamed to `guard`. This unifies terminology for guarded transitions and guard predicates (previously called "cond", or "conditional", predicates):

  ```diff
  someState: {
    on: {
      EVENT: {
        target: 'anotherState',
  -     cond: 'isValid'
  +     guard: 'isValid'
      }
    }
  }
  ```

- d3d6149c7: The `Machine()` function has been removed. Use the `createMachine()` function instead.

  ```diff
  -import { Machine } from 'xstate';
  +import { createMachine } from 'xstate';

  -const machine = Machine({
  +const machine = createMachine({
    // ...
  });
  ```

- d3d6149c7: The `interpreter.onError(...)` method has been removed. Use `interpreter.subscribe({ error(err) => { ... } })` instead.
- d3d6149c7: Actions are no longer called with `state`
- d3d6149c7: `spawn` is no longer importable from `xstate`. Instead you get it in `assign` like this:

  ```js
  assign((ctx, ev, { spawn }) => {
    return {
      ...ctx,
      actorRef: spawn(promiseActor),
    };
  });
  ```

  In addition to that, you can now `spawn` actors defined in your implementations object, in the same way that you were already able to do that with `invoke`. To do that just reference the defined actor like this:

  ```js
  spawn("promiseActor");
  ```

- d3d6149c7: `State` class has been removed and replaced by `MachineSnapshot` object. They largely have the same properties and methods. On of the main noticeable results of this change is that you can no longer check `state instanceof State`.
- d3d6149c7: Guard arguments are now consolidated into a single object argument. This is a breaking change for all guards that are called with arguments.

  ```diff
  - guard: (context, event) => {
  + guard: ({ context, event }) => {
    return context.count + event.value > 10;
  }
  ```

- d3d6149c7: The `service.batch(events)` method is no longer available.
- d3d6149c7: The `StateSchema` type has been removed from all generic type signatures.
- d3d6149c7: Removed `State['_internalQueue']`.
- d3d6149c7: `EmittedFrom` type helper has been renamed to `SnapshotFrom`.
- d3d6149c7: The `fromReducer(...)` function is now called `fromTransition(...)`.
- d3d6149c7: The `pure()` and `choose()` action creators have been removed, in favor of the more flexible `enqueueActions()` action creator:

  ```ts
  entry: [
    // pure(() => {
    //   return [
    //     'action1',
    //     'action2'
    //   ]
    // }),
    enqueueActions(({ enqueue }) => {
      enqueue("action1");
      enqueue("action2");
    }),
  ];
  ```

  ```ts
  entry: [
    // choose([
    //   {
    //     guard: 'someGuard',
    //     actions: ['action1', 'action2']
    //   }
    // ]),
    enqueueActions(({ enqueue, check }) => {
      if (check("someGuard")) {
        enqueue("action1");
        enqueue("action2");
      }
    }),
  ];
  ```

- d3d6149c7: Changed behavior of `always` transitions. Previously they were always selected after selecting any transition (including the `always` transitions). Because of that it was relatively easy to create an infinite loop using them.

  Now they are no longer selected if the preceeding transition doesn't change the state of a machine.

- d3d6149c7: **Breaking:** The `state.children` property is now a mapping of invoked actor IDs to their `ActorRef` instances.

  **Breaking:** The way that you interface with invoked/spawned actors is now through `ActorRef` instances. An `ActorRef` is an opaque reference to an `Actor`, which should be never referenced directly.

  **Breaking:** The `origin` of an `SCXML.Event` is no longer a string, but an `ActorRef` instance.

- d3d6149c7: The `services` option passed as the second argument to `createMachine(config, options)` is renamed to `actors`. Each value in `actors` should be a function that takes in `context` and `event` and returns a [behavior](TODO: link) for an actor. The provided behavior creators are:
  - `fromMachine`
  - `fromPromise`
  - `fromCallback`
  - `fromObservable`
  - `fromEventObservable`

  ```diff
  import { createMachine } from 'xstate';
  +import { fromPromise } from 'xstate/actors';

  const machine = createMachine(
    {
      // ...
      invoke: {
        src: 'fetchFromAPI'
      }
    },
    {
  -   services: {
  +   actors: {
  -     fetchFromAPI: (context, event) => {
  +     fetchFromAPI: (context, event) => fromPromise(() => {
          // ... (return a promise)
        })
      }
    }
  );
  ```

- d3d6149c7: The error event (`type: 'xstate.error.*'`) now has the error data on the `event.error` instead of `event.data`:

  ```diff
  // ...
  invoke: {
    src: 'someSrc',
    onError: {
      actions: ({ event }) => {
  -     event.data;
  +     event.error;
      }
    }
  }
  ```

- d3d6149c7: `_event` has been removed from all APIs and types. It was a wrapper structure containing the `event` that users were using directly.
- d3d6149c7: Actor types can now be specified in the `.types` property of `createMachine`:

  ```ts
  const fetcher = fromPromise(() => fetchUser());

  const machine = createMachine({
    types: {} as {
      actors: {
        src: "fetchData"; // src name (inline behaviors ideally inferred)
        id: "fetch1" | "fetch2"; // possible ids (optional)
        logic: typeof fetcher;
      };
    },
    invoke: {
      src: "fetchData", // strongly typed
      id: "fetch2", // strongly typed
      onDone: {
        actions: ({ event }) => {
          event.output; // strongly typed as { result: string }
        },
      },
      input: { foo: "hello" }, // strongly typed
    },
  });
  ```

- d3d6149c7: `Interpreter['off']` method has been removed.
- d3d6149c7: `.nextState` method has been removed from the `Interpreter`. `State#can` can be used to check if sending a particular event would lead to a state change.
- d3d6149c7: Support for compound string state values has been dropped from Machine's transition method. It's no longer allowed to call transition like this - `machine.transition('a.b', { type: 'NEXT' })`, instead it's required to use "state value" representation like this - `machine.transition({ a: 'b' }, { type: 'NEXT' })`.
- d3d6149c7: - Breaking: activities removed (can be invoked)

  Since activities can be considered invoked services, they can be implemented as such. Activities are services that do not send any events back to the parent machine, nor do they receive any events, other than a "stop" signal when the parent changes to a state where the activity is no longer active. This is modeled the same way as a callback service is modeled.

- d3d6149c7: Removed previously deprecated config properties: `onEntry`, `onExit`, `parallel` and `forward`.
- d3d6149c7: The `state._sessionid` property has been removed. It should be obtained directly from the actor: `actor.sessionId`.
- d3d6149c7: The `system` can now be accessed in all available actor logic creator functions:

  ```ts
  fromPromise(({ system }) => { ... });

  fromTransition((state, event, { system }) => { ... });

  fromObservable(({ system }) => { ... });

  fromEventObservable(({ system }) => { ... });

  fromCallback((sendBack, receive, { system }) => { ... });
  ```

- d3d6149c7: Typings for `Typestate` have been removed. The reason for this is that types for typestates needed to be manually specified, which is unsound because it is possible to specify _impossible_ typestates; i.e., typings for a state's `value` and `context` that are impossible to achieve.
- d3d6149c7: The `actor.onDone(...)` method is removed. Use `actor.subscribe({ complete() {... } })` instead.

  ```diff
  - actor.onDone(() => { ... })
  + actor.subscribe({
  +  complete() {
  +    // ...
  +  }
  +})
  ```

- d3d6149c7: The `createModel()` function has been removed in favor of relying on strong types in the machine configuration.
- d3d6149c7: `sync` option has been removed from `invoke` and `spawn`.
- d3d6149c7: Removed `State['event']`.
- d3d6149c7: The final `output` of a state machine is now specified directly in the `output` property of the machine config:

  ```ts
  const machine = createMachine({
    initial: "started",
    states: {
      started: {
        // ...
      },
      finished: {
        type: "final",
        // moved to the top level
        //
        // output: {
        //   status: 200
        // }
      },
    },
    // This will be the final output of the machine
    // present on `snapshot.output` and in the done events received by the parent
    // when the machine reaches the top-level final state ("finished")
    output: {
      status: 200,
    },
  });
  ```

- d3d6149c7: Invoked/spawned actors are no longer available on `service.children` - they can only be accessed from `state.children`.
- d3d6149c7: Removed `mapState` utility function.
- d3d6149c7: The `interpret(...)` function has been deprecated and renamed to `createActor(...)`:

  ```diff
  -import { interpret } from 'xstate';
  +import { createActor } from 'xstate';

  -const actor = interpret(machine);
  +const actor = createActor(machine);
  ```

- d3d6149c7: Prefix wildcard event descriptors are now supported. These are event descriptors ending with `".*"` which will match all events that start with the prefix (the partial event type before `".*"`):

  ```js
  // ...
  on: {
    'mouse.click': {/* ... */},
    // Matches events such as:
    // "pointer.move"
    // "pointer.move.out"
    // "pointer"
    'pointer.*': {/* ... */}
  }
  // ...
  ```

  Note: wildcards are only valid as the entire event type (`"*"`) or at the end of an event type, preceded by a period (`".*"`):
  - ✅ `"*"`
  - ✅ `"event.*"`
  - ✅ `"event.something.*"`
  - ❌ ~~`"event.*.something"`~~
  - ❌ ~~`"event*"`~~
  - ❌ ~~`"event*.some*thing"`~~
  - ❌ ~~`"*.something"`~~

- d3d6149c7: The interface for guard objects has changed. Notably, all guard parameters should be placed in the `params` property of the guard object:

  Example taken from [Custom Guards](https://xstate.js.org/docs/guides/guards.html#custom-guards):

  ```diff
  -cond: {
  +guard: {
  - name: 'searchValid', // `name` property no longer used
    type: 'searchValid',
  - minQueryLength: 3
  + params: {
  +   minQueryLength: 3
  + }
  }
  ```

- d3d6149c7: All transitions became internal by default. The style of the `target` pattern (`.child`, `sibling`, `#id`) has now no effect on the transition type.

  Internal transitions don't reenter their source state when the target lies within it. You can still create external transitions (ones that reenter the source state under the mentioned circumstances) by explicitly setting `external: true` on the given transition.

- d3d6149c7: `exit` actions of all states are no longer called when the machine gets stopped externally. Note that they are still called when the machine reaches its final state.
- d3d6149c7: `Machine#transition` no longer handles invalid state values such as values containing non-existent state regions. If you rehydrate your machines and change machine's schema then you should migrate your data accordingly on your own.
- d3d6149c7: Removed support for `service.send(type, payload)`. We are using `send` API at multiple places and this was the only one supporting this shape of parameters. Additionally, it had not strict TS types and using it was unsafe (type-wise).
- d3d6149c7: Spawned actors that have a referenced source (not inline) can be deeply persisted and restored:

  ```ts
  const machine = createMachine({
    context: ({ spawn }) => ({
      // This will be persisted
      ref: spawn("reducer", { id: "child" }),

      // This cannot be persisted:
      // ref: spawn(fromTransition((s) => s, { count: 42 }), { id: 'child' })
    }),
  }).provide({
    actors: {
      reducer: fromTransition((s) => s, { count: 42 }),
    },
  });
  ```

- d3d6149c7: Removed `State['actions']`. Actions are considered to be a side-effect of a transition, things that happen in the moment and are not meant to be persisted beyond that.

### Minor Changes

- d3d6149c7: `exports` field has been added to the `package.json` manifest. It limits what files can be imported from a package - it's no longer possible to import from files that are not considered to be a part of the public API.
- d3d6149c7: Merge `sendBack` and `receive` with other properties of `fromCallback` logic creator.

  ```ts
  const callbackLogic = fromCallback(({ input, system, self, sendBack, receive }) => { ... });
  ```

- d3d6149c7: The `state` option of `createActor(...)` has been renamed to `snapshot`:

  ```diff
  createActor(machine, {
  - state: someState
  + snapshot: someState
  })
  ```

  Likewise, the `.getPersistedState()` method has been renamed to `.getPersistedSnapshot()`:

  ```diff
  -actor.getPersistedState()
  +actor.getPersistedSnapshot()
  ```

- d3d6149c7: `spawn` can now benefit from the actor types. Its arguments are strongly-typed based on them.
- d3d6149c7: Significant improvements to error handling have been made:
  - Actors will no longer crash when an error is thrown in an observer (`actor.subscribe(observer)`).
  - Errors will be handled by observer's `.error()` handler:
    ```ts
    actor.subscribe({
      error: (error) => {
        // handle error
      },
    });
    ```
  - If an observer does not have an error handler, the error will be thrown in a clear stack so bug tracking services can collect it.

- d3d6149c7: You can now `spawnChild(...)` actors directly outside of `assign(...)` action creators:

  ```ts
  import { createMachine, spawnChild } from "xstate";

  const listenerMachine = createMachine({
    // ...
  });

  const parentMachine = createMachine({
    // ...
    on: {
      "listener.create": {
        entry: spawnChild(listenerMachine, { id: "listener" }),
      },
    },
    // ...
  });

  const actor = createActor(parentMachine).start();

  actor.send({ type: "listener.create" });

  actor.getSnapshot().children.listener; // ActorRefFrom<typeof listenerMachine>
  ```

- d3d6149c7: `onSnapshot` is now available for invoke configs. You can specify a transition there to be taken when a snapshot of an invoked actor gets updated. It works similarly to `onDone`/`onError`.
- d3d6149c7: Partial event descriptors are now type-safe:

  ```ts
  createMachine({
    types: {} as {
      events:
        | { type: "mouse.click.up"; direction: "up" }
        | { type: "mouse.click.down"; direction: "down" }
        | { type: "mouse.move" }
        | { type: "keypress" };
    },
    on: {
      "mouse.click.*": {
        actions: ({ event }) => {
          event.type;
          // 'mouse.click.up' | 'mouse.click.down'
          event.direction;
          // 'up' | 'down'
        },
      },
      "mouse.*": {
        actions: ({ event }) => {
          event.type;
          // 'mouse.click.up' | 'mouse.click.down' | 'mouse.move'
        },
      },
    },
  });
  ```

- d3d6149c7: `State.from`, `StateMachine#createState` and `StateMachine#resolveStateValue` were removed. They largely served the same purpose as `StateMachine#resolveState` and this is the method that is still available and can be used instead of them.
- d3d6149c7: Params of `actions` and `guards` can now be resolved dynamically

  ```ts
  createMachine({
    types: {} as {
      actions:
        { type: "greet"; params: { surname: string } } | { type: "poke" };
    },
    entry: {
      type: "greet",
      params: ({ context }) => ({
        surname: "Doe",
      }),
    },
  });
  ```

- d3d6149c7: Children IDs in combination with `setup` can now be typed using `types.children`:

  ```ts
  const machine = setup({
    types: {} as {
      children: {
        myId: "actorKey";
      };
    },
    actors: {
      actorKey: child,
    },
  }).createMachine({});

  const actorRef = createActor(machine).start();

  actorRef.getSnapshot().children.myId; // ActorRefFrom<typeof child> | undefined
  ```

- d3d6149c7: You can now specify guard types for machines:

  ```ts
  createMachine({
    types: {} as {
      guards:
        | {
            type: "isGreaterThan";
            params: {
              count: number;
            };
          }
        | { type: "plainGuard" };
    },
    // ...
  });
  ```

- d3d6149c7: You can now define strict tags for machines:

  ```ts
  createMachine({
    types: {} as {
      tags: "pending" | "success" | "error";
    },
    // ...
  });
  ```

- d3d6149c7: The `state.configuration` property has been renamed to `state.nodes`.

  ```diff
  - state.configuration
  + state.nodes
  ```

- d3d6149c7: The `onSnapshot: { ... }` transition object is now supported for invoked machines, observables, promises, and transition functions:

  ```ts
  const machine = createMachine({
    // ...
    invoke: [
      {
        src: createMachine({ ... }),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // machine state
          }
        }
      },
      {
        src: fromObservable(() => ...),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // observable value
          }
        }
      },
      {
        src: fromTransition((state, event) => { ... }, /* ... */),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // transition function return value
          }
        }
      }
    ]
  });
  ```

- d3d6149c7: The `stop(...)` action creator is renamed to `stopChild(...)`, to make it clear that only child actors may be stopped from the parent actor.
- d3d6149c7: Action parameters can now be directly accessed from the 2nd argument of the action implementation:

  ```ts
  const machine = createMachine(
    {
      // ...
      entry: {
        type: "greet",
        params: { message: "hello" },
      },
    },
    {
      actions: {
        greet: (_, params) => {
          params.message; // 'hello'
        },
      },
    },
  );
  ```

- d3d6149c7: Input types can now be specified for machines:

  ```ts
  const emailMachine = createMachine({
    types: {} as {
      input: {
        subject: string;
        message: string;
      };
    },
    context: ({ input }) => ({
      // Strongly-typed input!
      emailSubject: input.subject,
      emailBody: input.message.trim(),
    }),
  });

  const emailActor = interpret(emailMachine, {
    input: {
      // Strongly-typed input!
      subject: "Hello, world!",
      message: "This is a test.",
    },
  }).start();
  ```

- d3d6149c7: `xstate.done.state.*` events will now be generated recursively for all parallel states on the ancestors path.
- d3d6149c7: Actor logic creators now have access to `self`:

  ```ts
  const promiseLogic = fromPromise(({ self }) => { ... });

  const observableLogic = fromObservable(({ self }) => { ... });

  const callbackLogic = fromCallback((sendBack, receive, { self }) => { ... });

  const transitionLogic = fromTransition((state, event, { self }) => { ... }, ...);
  ```

- d3d6149c7: Guard parameters can now be directly accessed from the 2nd argument of the guard implementation:

  ```ts
  const machine = createMachine(
    {
      // ...
      on: {
        EVENT: {
          guard: {
            type: "isGreaterThan",
            params: { value: 10 },
          },
        },
      },
    },
    {
      guards: {
        isGreaterThan: (_, params) => {
          params.value; // 10
        },
      },
    },
  );
  ```

- d3d6149c7: You can now inspect actor system updates using the `inspect` option in `createActor(logic, { inspect })`. The types of **inspection events** you can observe include:
  - `@xstate.actor` - An actor ref has been created in the system
  - `@xstate.event` - An event was sent from a source actor ref to a target actor ref in the system
  - `@xstate.snapshot` - An actor ref emitted a snapshot due to a received event

  ```ts
  import { createMachine } from "xstate";

  const machine = createMachine({
    // ...
  });

  const actor = createActor(machine, {
    inspect: (inspectionEvent) => {
      if (inspectionEvent.type === "@xstate.actor") {
        console.log(inspectionEvent.actorRef);
      }

      if (inspectionEvent.type === "@xstate.event") {
        console.log(inspectionEvent.sourceRef);
        console.log(inspectionEvent.targetRef);
        console.log(inspectionEvent.event);
      }

      if (inspectionEvent.type === "@xstate.snapshot") {
        console.log(inspectionEvent.actorRef);
        console.log(inspectionEvent.event);
        console.log(inspectionEvent.snapshot);
      }
    },
  });
  ```

- d3d6149c7: Added support for expressions to `cancel` action.
- d3d6149c7: The new `enqueueActions(...)` action creator can now be used to enqueue actions to be executed. This is a helpful alternative to the `pure(...)` and `choose(...)` action creators.

  ```ts
  const machine = createMachine({
    // ...
    entry: enqueueActions(({ context, event, enqueue, check }) => {
      // assign action
      enqueue.assign({
        count: context.count + 1,
      });

      // Conditional actions (replaces choose(...))
      if (event.someOption) {
        enqueue.sendTo("someActor", { type: "blah", thing: context.thing });

        // other actions
        enqueue("namedAction");
        // with params
        enqueue({ type: "greet", params: { message: "hello" } });
      } else {
        // inline
        enqueue(() => console.log("hello"));

        // even built-in actions
      }

      // Use check(...) to conditionally enqueue actions based on a guard
      if (check({ type: "someGuard" })) {
        // ...
      }

      // no return
    }),
  });
  ```

- d3d6149c7: The default `timeout` for `waitFor(...)` is now `Infinity` instead of 10 seconds.
- d3d6149c7: You can now specify action types for machines:

  ```ts
  createMachine({
    types: {} as {
      actions: { type: "greet"; params: { name: string } };
    },
    entry: [
      {
        type: "greet",
        params: {
          name: "David",
        },
      },
      // @ts-expect-error
      { type: "greet" },
      // @ts-expect-error
      { type: "unknownAction" },
    ],
    // ...
  });
  ```

- d3d6149c7: The `state.meta` getter has been replaced with `state.getMeta()` methods:

  ```diff
  - state.meta
  + state.getMeta()
  ```

- d3d6149c7: Output types can now be specified in the machine:

  ```ts
  const machine = createMachine({
    types: {} as {
      output: {
        result: "pass" | "fail";
        score: number;
      };
    },
    // ...
  });

  const actor = createActor(machine);

  // ...

  const snapshot = actor.getSnapshot();

  if (snapshot.output) {
    snapshot.output.result;
    // strongly typed as 'pass' | 'fail'
    snapshot.output.score;
    // strongly typed as number
  }
  ```

- d3d6149c7: Added interop observable symbols to `ActorRef` so that actor refs are compatible with libraries like RxJS.
- d3d6149c7: You can now use the `setup({ ... }).createMachine({ ... })` function to setup implementations for `actors`, `actions`, `guards`, and `delays` that will be used in the created machine:

  ```ts
  import { setup, createMachine } from "xstate";

  const fetchUser = fromPromise(async ({ input }) => {
    const response = await fetch(`/user/${input.id}`);
    const user = await response.json();
    return user;
  });

  const machine = setup({
    actors: {
      fetchUser,
    },
    actions: {
      clearUser: assign({ user: undefined }),
    },
    guards: {
      isUserAdmin: (_, params) => params.user.role === "admin",
    },
  }).createMachine({
    // ...
    invoke: {
      // Strongly typed!
      src: "fetchUser",
      input: ({ context }) => ({ id: context.userId }),
      onDone: {
        guard: {
          type: "isUserAdmin",
          params: ({ context }) => ({ user: context.user }),
        },
        target: "success",
        actions: assign({ user: ({ event }) => event.output }),
      },
      onError: {
        target: "failure",
        actions: "clearUser",
      },
    },
  });
  ```

- d3d6149c7: You can now specify delay types for machines:

  ```ts
  createMachine({
    types: {} as {
      delays: "one second" | "one minute";
    },
    // ...
  });
  ```

- d3d6149c7: The event type of internal `after` events changed from `xstate.after(1000)#some.state.id` to `xstate.after.1000.some.state.id` for consistency.
- d3d6149c7: pr: #4498
  author: @Andarist
  author: @davidkpiano

  State values and `snapshot.matches()` argument are now strongly-typed when using the `setup` API.

### Patch Changes

- d3d6149c7: The `machine.options` property has been renamed to `machine.implementations`
- d3d6149c7: Fixed an issue with inline actions not being correctly executed when there was an equally named action provided through the `implementations` argument.
- d3d6149c7: Fixed a runtime crash related to machines with their root state's type being final (`createMachine({ type: 'final' })`).
- d3d6149c7: Added support to `stateIn` guard for checking a combination of an ID and a path, eg. `stateIn('#b.B1')`.
- d3d6149c7: Remove `State['changed']`. A new instance of `State` is being created if there are matching transitions for the received event. If there are no matching transitions then the current state is being returned.
- d3d6149c7: Removed the ability to configure transitions using arrays:

  ```ts
  createMachine({
    on: [{ event: "FOO", target: "#id" }],
    // ...
  });
  ```

  Only regular object-based configs will be supported from now on:

  ```ts
  createMachine({
    on: {
      FOO: "#id",
    },
    // ...
  });
  ```

- d3d6149c7: Fixed an issue with actors not being reinstantiated correctly when an actor with the same ID was first stopped and then invoked/spawned again in the same microstep.

## 5.0.0-beta.54

### Major Changes

- [#4535](https://github.com/statelyai/xstate/pull/4535) [`6a9fa1f11`](https://github.com/statelyai/xstate/commit/6a9fa1f11864e42a986822f407a136a92ae6567c) Thanks [@Andarist](https://github.com/Andarist)! - The `escalate()` action is removed. Just throw an error normally.

- [#4539](https://github.com/statelyai/xstate/pull/4539) [`a2a377f47`](https://github.com/statelyai/xstate/commit/a2a377f47ac8832dc099bab61281e4a0b6005542) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The error event (`type: 'xstate.error.*'`) now has the error data on the `event.error` instead of `event.data`:

  ```diff
  // ...
  invoke: {
    src: 'someSrc',
    onError: {
      actions: ({ event }) => {
  -     event.data;
  +     event.error;
      }
    }
  }
  ```

## 5.0.0-beta.53

### Minor Changes

- [#4533](https://github.com/statelyai/xstate/pull/4533) [`2495aa21d`](https://github.com/statelyai/xstate/commit/2495aa21d87f63d8aa543135a53420ee6cc97d51) Thanks [@Andarist](https://github.com/Andarist)! - The `state` option of `createActor(...)` has been renamed to `snapshot`:

  ```diff
  createActor(machine, {
  - state: someState
  + snapshot: someState
  })
  ```

  Likewise, the `.getPersistedState()` method has been renamed to `.getPersistedSnapshot()`:

  ```diff
  -actor.getPersistedState()
  +actor.getPersistedSnapshot()
  ```

## 5.0.0-beta.52

### Major Changes

- [#4531](https://github.com/statelyai/xstate/pull/4531) [`a5b198340`](https://github.com/statelyai/xstate/commit/a5b198340ea6225e21177852816c95fb054c21c7) Thanks [@Andarist](https://github.com/Andarist)! - The order of type parameters in `ActorRef` has been changed from from `ActorRef<TEvent, TSnapshot>` to `ActorRef<TSnapshot, TEvent>` for consistency with other types.

- [#4529](https://github.com/statelyai/xstate/pull/4529) [`43843ea26`](https://github.com/statelyai/xstate/commit/43843ea260e38c487fbbb9b56df291ded0d2c5a0) Thanks [@Andarist](https://github.com/Andarist)! - The `pure()` and `choose()` action creators have been removed, in favor of the more flexible `enqueueActions()` action creator:

  ```ts
  entry: [
    // pure(() => {
    //   return [
    //     'action1',
    //     'action2'
    //   ]
    // }),
    enqueueActions(({ enqueue }) => {
      enqueue("action1");
      enqueue("action2");
    }),
  ];
  ```

  ```ts
  entry: [
    // choose([
    //   {
    //     guard: 'someGuard',
    //     actions: ['action1', 'action2']
    //   }
    // ]),
    enqueueActions(({ enqueue, check }) => {
      if (check("someGuard")) {
        enqueue("action1");
        enqueue("action2");
      }
    }),
  ];
  ```

### Minor Changes

- [#4521](https://github.com/statelyai/xstate/pull/4521) [`355e89627`](https://github.com/statelyai/xstate/commit/355e896278ed05ded56afa2b66fbbed75d8d1c71) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The event type of internal `after` events changed from `xstate.after(1000)#some.state.id` to `xstate.after.1000.some.state.id` for consistency.

## 5.0.0-beta.51

### Minor Changes

- [#4429](https://github.com/statelyai/xstate/pull/4429) [`7bcc62cbc`](https://github.com/statelyai/xstate/commit/7bcc62cbcc29e9247c3fc442a59e693cb5eeb078) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The new `enqueueActions(...)` action creator can now be used to enqueue actions to be executed. This is a helpful alternative to the `pure(...)` and `choose(...)` action creators.

  ```ts
  const machine = createMachine({
    // ...
    entry: enqueueActions(({ context, event, enqueue, check }) => {
      // assign action
      enqueue.assign({
        count: context.count + 1,
      });

      // Conditional actions (replaces choose(...))
      if (event.someOption) {
        enqueue.sendTo("someActor", { type: "blah", thing: context.thing });

        // other actions
        enqueue("namedAction");
        // with params
        enqueue({ type: "greet", params: { message: "hello" } });
      } else {
        // inline
        enqueue(() => console.log("hello"));

        // even built-in actions
      }

      // Use check(...) to conditionally enqueue actions based on a guard
      if (check({ type: "someGuard" })) {
        // ...
      }

      // no return
    }),
  });
  ```

## 5.0.0-beta.50

### Major Changes

- [#4492](https://github.com/statelyai/xstate/pull/4492) [`63d923857`](https://github.com/statelyai/xstate/commit/63d923857592437dc174518ba02e061082f629cf) Thanks [@Andarist](https://github.com/Andarist)! - All errors caught while executing the actor should now consistently include the error in its `snapshot.error` and should be reported to the closest `error` listener.

### Patch Changes

- [#4523](https://github.com/statelyai/xstate/pull/4523) [`e21e3f959`](https://github.com/statelyai/xstate/commit/e21e3f959971efbe1add5646a0adef04cf913524) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with contextual parameters in input factories of input-less actors

## 5.0.0-beta.49

### Minor Changes

- [#4509](https://github.com/statelyai/xstate/pull/4509) [`560415283`](https://github.com/statelyai/xstate/commit/5604152835f099bbdfbe8d1734e7afbe93c50d72) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Refactor callback logic to not send self-event

- [#4498](https://github.com/statelyai/xstate/pull/4498) [`02e14f6`](https://github.com/statelyai/xstate/commit/02e14f66cfff88003a99902a91335aba8fc10801) Thanks [@Andarist](https://github.com/Andarist), [@davidkpiano](https://github.com/davidkpiano)! - State values and `snapshot.matches()` argument are now strongly-typed when using the `setup` API.

### Patch Changes

- [#4516](https://github.com/statelyai/xstate/pull/4516) [`daf532b2f`](https://github.com/statelyai/xstate/commit/daf532b2f2ec634ec9d7c0afe25bdf1b7adb54fd) Thanks [@Andarist](https://github.com/Andarist)! - Export all TS snapshot types to fix type portability errors that could be reported when generating declaration files for files depending on `xstate`.

## 5.0.0-beta.48

### Patch Changes

- [#4499](https://github.com/statelyai/xstate/pull/4499) [`c9908b7fb`](https://github.com/statelyai/xstate/commit/c9908b7fbc393999122388f5bf437511fe5cfadc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fixed the `TActor` type passed down by `setup` in absence of provided actors.

## 5.0.0-beta.47

### Minor Changes

- [#4488](https://github.com/statelyai/xstate/pull/4488) [`9ca3c3dcf`](https://github.com/statelyai/xstate/commit/9ca3c3dcf25aba67aab5b6390766c273e9eba766) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `spawn(...)` action creator has been renamed to `spawnChild(...)` to avoid confusion.

  ```ts
  import { spawnChild, assign } from "xstate";

  const childMachine = createMachine({
    on: {
      someEvent: {
        actions: [
          // spawnChild(...) instead of spawn(...)
          spawnChild("someSrc"),

          // spawn() is used inside of assign()
          assign({
            anotherRef: ({ spawn }) => spawn("anotherSrc"),
          }),
        ],
      },
    },
  });
  ```

- [#4488](https://github.com/statelyai/xstate/pull/4488) [`9ca3c3dcf`](https://github.com/statelyai/xstate/commit/9ca3c3dcf25aba67aab5b6390766c273e9eba766) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `stop(...)` action creator is renamed to `stopChild(...)`, to make it clear that only child actors may be stopped from the parent actor.

## 5.0.0-beta.46

### Major Changes

- [#4478](https://github.com/statelyai/xstate/pull/4478) [`384f0ffc7`](https://github.com/statelyai/xstate/commit/384f0ffc712a36846d97b58195eeaa71edbc67f5) Thanks [@Andarist](https://github.com/Andarist)! - Removed `MachineSnapshot['nextEvents']`.

### Minor Changes

- [#4480](https://github.com/statelyai/xstate/pull/4480) [`3e610a1f3`](https://github.com/statelyai/xstate/commit/3e610a1f3b2a56e58fd1f68fe41f5f7beed31fd8) Thanks [@Andarist](https://github.com/Andarist)! - Children IDs in combination with `setup` can now be typed using `types.children`:

  ```ts
  const machine = setup({
    types: {} as {
      children: {
        myId: "actorKey";
      };
    },
    actors: {
      actorKey: child,
    },
  }).createMachine({});

  const actorRef = createActor(machine).start();

  actorRef.getSnapshot().children.myId; // ActorRefFrom<typeof child> | undefined
  ```

### Patch Changes

- [#4491](https://github.com/statelyai/xstate/pull/4491) [`c0025c3ce`](https://github.com/statelyai/xstate/commit/c0025c3ceb9a18c7588dc303f71b3de9378258a5) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with actors deep in the tree failing to rehydrate.

## 5.0.0-beta.45

### Minor Changes

- [#4467](https://github.com/statelyai/xstate/pull/4467) [`3c71e537d`](https://github.com/statelyai/xstate/commit/3c71e537db724eee19ab857a9723f82e2ac5d8ca) Thanks [@Andarist](https://github.com/Andarist)! - The `state.configuration` property has been renamed to `state.nodes`.

  ```diff
  - state.configuration
  + state.nodes
  ```

- [#4467](https://github.com/statelyai/xstate/pull/4467) [`3c71e537d`](https://github.com/statelyai/xstate/commit/3c71e537db724eee19ab857a9723f82e2ac5d8ca) Thanks [@Andarist](https://github.com/Andarist)! - The `state.meta` getter has been replaced with `state.getMeta()` methods:

  ```diff
  - state.meta
  + state.getMeta()
  ```

- [#4353](https://github.com/statelyai/xstate/pull/4353) [`a3a11c84e`](https://github.com/statelyai/xstate/commit/a3a11c84e30c86afd63e47c77a46a61d926291d1) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now use the `setup({ ... }).createMachine({ ... })` function to setup implementations for `actors`, `actions`, `guards`, and `delays` that will be used in the created machine:

  ```ts
  import { setup, createMachine } from "xstate";

  const fetchUser = fromPromise(async ({ input }) => {
    const response = await fetch(`/user/${input.id}`);
    const user = await response.json();
    return user;
  });

  const machine = setup({
    actors: {
      fetchUser,
    },
    actions: {
      clearUser: assign({ user: undefined }),
    },
    guards: {
      isUserAdmin: (_, params) => params.user.role === "admin",
    },
  }).createMachine({
    // ...
    invoke: {
      // Strongly typed!
      src: "fetchUser",
      input: ({ context }) => ({ id: context.userId }),
      onDone: {
        guard: {
          type: "isUserAdmin",
          params: ({ context }) => ({ user: context.user }),
        },
        target: "success",
        actions: assign({ user: ({ event }) => event.output }),
      },
      onError: {
        target: "failure",
        actions: "clearUser",
      },
    },
  });
  ```

### Patch Changes

- [#4476](https://github.com/statelyai/xstate/pull/4476) [`6777c328d`](https://github.com/statelyai/xstate/commit/6777c328dfcad0a6bd113ca9f2a201344911356e) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `onSnapshot` not working after rehydration.

## 5.0.0-beta.44

### Major Changes

- [#4448](https://github.com/statelyai/xstate/pull/4448) [`9c4353020`](https://github.com/statelyai/xstate/commit/9c435302042be8090e78dc75fe4a9288a64dbb11) Thanks [@Andarist](https://github.com/Andarist)! - `isState`/`isStateConfig` were replaced by `isMachineSnapshot`. Similarly, `AnyState` type was deprecated and it's replaced by `AnyMachineSnapshot` type.

### Patch Changes

- [#4463](https://github.com/statelyai/xstate/pull/4463) [`178deadac`](https://github.com/statelyai/xstate/commit/178deadac5dc29c1b7a749936622456d98294fa5) Thanks [@Andarist](https://github.com/Andarist)! - `invoke` and `spawn` will now require `input` to be provided if the used actor requires it.

- [#4464](https://github.com/statelyai/xstate/pull/4464) [`5278a9895`](https://github.com/statelyai/xstate/commit/5278a989573bc8a78bd89f5950654be6b1eaad49) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not being able to target actors registered with `systemId` from within initial actions.

## 5.0.0-beta.43

### Major Changes

- [#4451](https://github.com/statelyai/xstate/pull/4451) [`21f18b54b`](https://github.com/statelyai/xstate/commit/21f18b54b6badec8a34e3349d2bf360e0648abf4) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to configure `input` within the implementations object. You no longer can do this:

  ```ts
  createMachine(
    {
      invoke: {
        src: "child",
      },
    },
    {
      actors: {
        child: {
          src: childMachine,
          input: "foo",
        },
      },
    },
  );
  ```

  The `input` can only be provided within the config of the machine.

## 5.0.0-beta.42

### Major Changes

- [#4438](https://github.com/statelyai/xstate/pull/4438) [`7bbf41d7d`](https://github.com/statelyai/xstate/commit/7bbf41d7d17257d2b2a2675494f68cbae8dc19fd) Thanks [@Andarist](https://github.com/Andarist)! - Removed `State#toStrings` method.

- [#4443](https://github.com/statelyai/xstate/pull/4443) [`18862e53c`](https://github.com/statelyai/xstate/commit/18862e53cc24c38db6e21f5aecac501942db1d9d) Thanks [@Andarist](https://github.com/Andarist)! - `State` class has been removed and replaced by `MachineSnapshot` object. They largely have the same properties and methods. On of the main noticeable results of this change is that you can no longer check `state instanceof State`.

- [#4444](https://github.com/statelyai/xstate/pull/4444) [`d6e41a923`](https://github.com/statelyai/xstate/commit/d6e41a923bfaa9e39fdd60d4bbee661bd048dfaf) Thanks [@Andarist](https://github.com/Andarist)! - Removed `mapState` utility function.

### Minor Changes

- [#4440](https://github.com/statelyai/xstate/pull/4440) [`10d95393a`](https://github.com/statelyai/xstate/commit/10d95393a3bfdfab31a9670ae56751e7557a4a17) Thanks [@Andarist](https://github.com/Andarist)! - `State.from`, `StateMachine#createState` and `StateMachine#resolveStateValue` were removed. They largely served the same purpose as `StateMachine#resolveState` and this is the method that is still available and can be used instead of them.

## 5.0.0-beta.41

### Major Changes

- [#4423](https://github.com/statelyai/xstate/pull/4423) [`8fb984494`](https://github.com/statelyai/xstate/commit/8fb98449471a67ad4231c2ce18d88d511b1112f8) Thanks [@Andarist](https://github.com/Andarist)! - Removed `Interpreter['status']` from publicly available properties.

### Minor Changes

- [#4435](https://github.com/statelyai/xstate/pull/4435) [`37d879335`](https://github.com/statelyai/xstate/commit/37d879335c3c9ad1c28533bef4768ed0411fa0e8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The default `timeout` for `waitFor(...)` is now `Infinity` instead of 10 seconds.

## 5.0.0-beta.40

### Minor Changes

- [#4414](https://github.com/statelyai/xstate/pull/4414) [`26fbc6c85`](https://github.com/statelyai/xstate/commit/26fbc6c8598f8621ce0ba510390f536e41d773d7) Thanks [@davidkpiano](https://github.com/davidkpiano)! - All inspector events (snapshot, event, actor) now have a common `actorRef` property. This makes it easier to discern which inspection event is for which actor:

  ```ts
  const actor = createActor(someMachine, {
    inspect: (event) => {
      // Was previously a type error
      if (event.actorRef === actor) {
        // This event is for the root actor
      }

      if (event.type === "@xstate.event") {
        // previously event.targetRef
        event.actorRef;
      }
    },
  });
  ```

  In the `'xstate.event'` event, the `actorRef` property is now the target actor (recipient of the event). Previously, this was the `event.targetRef` property (which is now removed).

### Patch Changes

- [#4425](https://github.com/statelyai/xstate/pull/4425) [`74baddc1b`](https://github.com/statelyai/xstate/commit/74baddc1b3881d9143f01c02e10c741d1d4cfef4) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with persisting children that got rehydrated.

## 5.0.0-beta.39

### Minor Changes

- [#4407](https://github.com/statelyai/xstate/pull/4407) [`c46a80015`](https://github.com/statelyai/xstate/commit/c46a80015a2332c39cb34dbbe2d32d13beeb9c45) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Internal: changed the actor context type from `ActorContext` to `ActorScope` to mitigate confusion.

### Patch Changes

- [#4404](https://github.com/statelyai/xstate/pull/4404) [`a91fdea06`](https://github.com/statelyai/xstate/commit/a91fdea0686ccef459b0f99ebc614903f38cbe30) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that caused non-active children to be rehydrated.

- [#4368](https://github.com/statelyai/xstate/pull/4368) [`5393e82df`](https://github.com/statelyai/xstate/commit/5393e82df1445c29920f477bf2855d5a387317ed) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with parallel regions sometimes not being correctly reentered when taking transitions targeting other parallel regions.

## 5.0.0-beta.38

### Minor Changes

- [#4329](https://github.com/statelyai/xstate/pull/4329) [`41f5a7dc5`](https://github.com/statelyai/xstate/commit/41f5a7dc59a2cd946dff937664de2fa14780b007) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now `spawn(...)` actors directly outside of `assign(...)` action creators:

  ```ts
  import { createMachine, spawn } from "xstate";

  const listenerMachine = createMachine({
    // ...
  });

  const parentMachine = createMachine({
    // ...
    on: {
      "listener.create": {
        entry: spawn(listenerMachine, { id: "listener" }),
      },
    },
    // ...
  });

  const actor = createActor(parentMachine).start();

  actor.send({ type: "listener.create" });

  actor.getSnapshot().children.listener; // ActorRefFrom<typeof listenerMachine>
  ```

- [#4257](https://github.com/statelyai/xstate/pull/4257) [`531a63482`](https://github.com/statelyai/xstate/commit/531a634827c0a7a88f5c2720109e953d203e077a) Thanks [@Andarist](https://github.com/Andarist)! - Action parameters can now be directly accessed from the 2nd argument of the action implementation:

  ```ts
  const machine = createMachine(
    {
      // ...
      entry: {
        type: "greet",
        params: { message: "hello" },
      },
    },
    {
      actions: {
        greet: (_, params) => {
          params.message; // 'hello'
        },
      },
    },
  );
  ```

- [#4257](https://github.com/statelyai/xstate/pull/4257) [`531a63482`](https://github.com/statelyai/xstate/commit/531a634827c0a7a88f5c2720109e953d203e077a) Thanks [@Andarist](https://github.com/Andarist)! - Guard parameters can now be directly accessed from the 2nd argument of the guard implementation:

  ```ts
  const machine = createMachine(
    {
      // ...
      on: {
        EVENT: {
          guard: {
            type: "isGreaterThan",
            params: { value: 10 },
          },
        },
      },
    },
    {
      guards: {
        isGreaterThan: (_, params) => {
          params.value; // 10
        },
      },
    },
  );
  ```

### Patch Changes

- [#4405](https://github.com/statelyai/xstate/pull/4405) [`a01169eb2`](https://github.com/statelyai/xstate/commit/a01169eb20db30724e7fb086d7b59837525ec406) Thanks [@Andarist](https://github.com/Andarist)! - Fixed crash on a `systemId` synchronous re-registration attempt that could happen, for example, when dealing with reentering transitions.

- [#4401](https://github.com/statelyai/xstate/pull/4401) [`eea74c594`](https://github.com/statelyai/xstate/commit/eea74c5943e9b2157934d260b793e06169099b41) Thanks [@Andarist](https://github.com/Andarist)! - Fixed the issue with stopped state machines not updating their snapshots with that information.

- [#4403](https://github.com/statelyai/xstate/pull/4403) [`3f84bba72`](https://github.com/statelyai/xstate/commit/3f84bba72145a98d0dbdf10630371351851f2346) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with rehydrated actors not registering themselves in the system.

## 5.0.0-beta.37

### Major Changes

- [#4234](https://github.com/statelyai/xstate/pull/4234) [`57814f46d`](https://github.com/statelyai/xstate/commit/57814f46dec425973d52e4b630752ee4824fd9a9) Thanks [@Andarist](https://github.com/Andarist)! - Atomic and parallel states should no longer be reentered when the transition target doesn't escape them. You can get the reentering behavior by configuring `reenter: true` for the transition.

### Patch Changes

- [#4387](https://github.com/statelyai/xstate/pull/4387) [`0be0ef015`](https://github.com/statelyai/xstate/commit/0be0ef015425c8ad46e1afb8c39d3679786b1b10) Thanks [@Andarist](https://github.com/Andarist)! - Added support to `stateIn` guard for checking a combination of an ID and a path, eg. `stateIn('#b.B1')`.

- [#4384](https://github.com/statelyai/xstate/pull/4384) [`e0bbe3397`](https://github.com/statelyai/xstate/commit/e0bbe339752980f7b84670faf6ca80529885c838) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that caused parallel states with direct final children to be completed without all regions being in their final states.

## 4.38.3

### Patch Changes

- [#4380](https://github.com/statelyai/xstate/pull/4380) [`e9e065822`](https://github.com/statelyai/xstate/commit/e9e06582215abedf118cf2165e635eccb8e44251) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `exit` actions sometimes being called twice when a machine reaches its final state and leads its parent to stopping it at the same time.

## 5.0.0-beta.36

### Major Changes

- [#4372](https://github.com/statelyai/xstate/pull/4372) [`c19e6fb1e`](https://github.com/statelyai/xstate/commit/c19e6fb1e32ee84644d0029af0ac439b6137dd06) Thanks [@Andarist](https://github.com/Andarist)! - Removed `State['_internalQueue']`.

- [#4371](https://github.com/statelyai/xstate/pull/4371) [`8b3f6647c`](https://github.com/statelyai/xstate/commit/8b3f6647c70c7bf98c76284bf41c6fbad8e1a63d) Thanks [@Andarist](https://github.com/Andarist)! - Changed behavior of `always` transitions. Previously they were always selected after selecting any transition (including the `always` transitions). Because of that it was relatively easy to create an infinite loop using them.

  Now they are no longer selected if the preceeding transition doesn't change the state of a machine.

- [#4377](https://github.com/statelyai/xstate/pull/4377) [`14cb2ed0c`](https://github.com/statelyai/xstate/commit/14cb2ed0c211b199b7bb119686df800f729677d5) Thanks [@Andarist](https://github.com/Andarist)! - `exit` actions of all states are no longer called when the machine gets stopped externally. Note that they are still called when the machine reaches its final state.

### Patch Changes

- [#4376](https://github.com/statelyai/xstate/pull/4376) [`078eaaddd`](https://github.com/statelyai/xstate/commit/078eaaddd5eb6a9258ad6adfad6e3778e7f74f96) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with exit actions being called twice when machine reached its final state.

## 5.0.0-beta.35

### Major Changes

- [#4363](https://github.com/statelyai/xstate/pull/4363) [`3513280db`](https://github.com/statelyai/xstate/commit/3513280db56106f0113aac9dc3b9bb603853f085) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to target deep descendants with the `initial` property.

- [#4363](https://github.com/statelyai/xstate/pull/4363) [`3513280db`](https://github.com/statelyai/xstate/commit/3513280db56106f0113aac9dc3b9bb603853f085) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to target multiple descendants with the `initial` property.

- [#4216](https://github.com/statelyai/xstate/pull/4216) [`04cad53e0`](https://github.com/statelyai/xstate/commit/04cad53e07da2beb37520fb3c9e165fbf7b5bf86) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to define delayed transitions using an array. Only object variant is supported now:

  ```ts
  createMachine({
    initial: "a",
    states: {
      a: {
        after: {
          10000: "b",
          noon: "c",
        },
      },
      // ...
    },
  });
  ```

- [#3921](https://github.com/statelyai/xstate/pull/3921) [`0ca1b860c`](https://github.com/statelyai/xstate/commit/0ca1b860c99bac1e9187e3ca392ad3fbb0626b5d) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Spawned actors that have a referenced source (not inline) can be deeply persisted and restored:

  ```ts
  const machine = createMachine({
    context: ({ spawn }) => ({
      // This will be persisted
      ref: spawn("reducer", { id: "child" }),

      // This cannot be persisted:
      // ref: spawn(fromTransition((s) => s, { count: 42 }), { id: 'child' })
    }),
  }).provide({
    actors: {
      reducer: fromTransition((s) => s, { count: 42 }),
    },
  });
  ```

### Minor Changes

- [#4358](https://github.com/statelyai/xstate/pull/4358) [`03ac5c013`](https://github.com/statelyai/xstate/commit/03ac5c013507bcd899416ed0f3f849b939bf1bee) Thanks [@Andarist](https://github.com/Andarist)! - `xstate.done.state.*` events will now be generated recursively for all parallel states on the ancestors path.

### Patch Changes

- [#4361](https://github.com/statelyai/xstate/pull/4361) [`1a00b5a54`](https://github.com/statelyai/xstate/commit/1a00b5a54c3dc9b13afc187eac06d912411653cc) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a runtime crash related to machines with their root state's type being final (`createMachine({ type: 'final' })`).

- [#4357](https://github.com/statelyai/xstate/pull/4357) [`84c46c1ae`](https://github.com/statelyai/xstate/commit/84c46c1ae95cea34355245a12ca2471eca996337) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not all actions of initial transitions resolving to the initial state of the machine itself being executed.

- [#4356](https://github.com/statelyai/xstate/pull/4356) [`81b6edafd`](https://github.com/statelyai/xstate/commit/81b6edafd6386d822c3b12c9e12e025ab4f843ad) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with actions of initial transitions being called too many times.

## 5.0.0-beta.34

### Patch Changes

- [#4351](https://github.com/statelyai/xstate/pull/4351) [`6f1818365`](https://github.com/statelyai/xstate/commit/6f1818365922749a50501a7475e0309fa4d229ca) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that prevented `invoke.input` from seeing the context updated by the same-level `entry` actions.

- [#4344](https://github.com/statelyai/xstate/pull/4344) [`f9b17f1e9`](https://github.com/statelyai/xstate/commit/f9b17f1e9aa7fed15749af85c27004bc6ec9a24a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Inspection events are now exported:

  ```ts
  import type {
    InspectedActorEvent,
    InspectedEventEvent,
    InspectedSnapshotEvent,
    InspectionEvent,
  } from "xstate";
  ```

## 5.0.0-beta.33

### Minor Changes

- [#4082](https://github.com/statelyai/xstate/pull/4082) [`13480c3a9`](https://github.com/statelyai/xstate/commit/13480c3a9183231ddf1c9c195f310a6d38c68c5b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now inspect actor system updates using the `inspect` option in `createActor(logic, { inspect })`. The types of **inspection events** you can observe include:
  - `@xstate.actor` - An actor ref has been created in the system
  - `@xstate.event` - An event was sent from a source actor ref to a target actor ref in the system
  - `@xstate.snapshot` - An actor ref emitted a snapshot due to a received event

  ```ts
  import { createMachine } from "xstate";

  const machine = createMachine({
    // ...
  });

  const actor = createActor(machine, {
    inspect: (inspectionEvent) => {
      if (inspectionEvent.type === "@xstate.actor") {
        console.log(inspectionEvent.actorRef);
      }

      if (inspectionEvent.type === "@xstate.event") {
        console.log(inspectionEvent.sourceRef);
        console.log(inspectionEvent.targetRef);
        console.log(inspectionEvent.event);
      }

      if (inspectionEvent.type === "@xstate.snapshot") {
        console.log(inspectionEvent.actorRef);
        console.log(inspectionEvent.event);
        console.log(inspectionEvent.snapshot);
      }
    },
  });
  ```

### Patch Changes

- [#4336](https://github.com/statelyai/xstate/pull/4336) [`17da18692`](https://github.com/statelyai/xstate/commit/17da18692ce33a1c7ab9e2dee8022ebc6c7899fc) Thanks [@Andarist](https://github.com/Andarist)! - Invoked actors will no longer be automatically started (added to `.children`) when those children are missing in the persisted state.

## 5.0.0-beta.32

### Patch Changes

- [#4335](https://github.com/statelyai/xstate/pull/4335) [`ba111c32c`](https://github.com/statelyai/xstate/commit/ba111c32c863ef07aaedc44111d404cef8bff3e4) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Composable (e.g. higher-order) logic should now work as expected for state machine logic, as well as all other types of logic.

- [#4330](https://github.com/statelyai/xstate/pull/4330) [`9f69d46a6`](https://github.com/statelyai/xstate/commit/9f69d46a645dfe8060180a34fcfe1a5c2ab08fa2) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with rehydrated actors not having their internal reference to the parent set correctly.

## 5.0.0-beta.31

### Major Changes

- [#4306](https://github.com/statelyai/xstate/pull/4306) [`30e3cb216`](https://github.com/statelyai/xstate/commit/30e3cb21633c0460e3ee4b9e7ea5c538b9ef1264) Thanks [@Andarist](https://github.com/Andarist)! - The final `output` of a state machine is now specified directly in the `output` property of the machine config:

  ```ts
  const machine = createMachine({
    initial: "started",
    states: {
      started: {
        // ...
      },
      finished: {
        type: "final",
        // moved to the top level
        //
        // output: {
        //   status: 200
        // }
      },
    },
    // This will be the final output of the machine
    // present on `snapshot.output` and in the done events received by the parent
    // when the machine reaches the top-level final state ("finished")
    output: {
      status: 200,
    },
  });
  ```

### Minor Changes

- [#4172](https://github.com/statelyai/xstate/pull/4172) [`aeef5e2d0`](https://github.com/statelyai/xstate/commit/aeef5e2d0c31aeae702b5cb65e77a07fefb30325) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `onSnapshot: { ... }` transition object is now supported for invoked machines, observables, promises, and transition functions:

  ```ts
  const machine = createMachine({
    // ...
    invoke: [
      {
        src: createMachine({ ... }),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // machine state
          }
        }
      },
      {
        src: fromObservable(() => ...),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // observable value
          }
        }
      },
      {
        src: fromTransition((state, event) => { ... }, /* ... */),
        onSnapshot: {
          actions: (context, event) => {
            event.snapshot; // transition function return value
          }
        }
      }
    ]
  });
  ```

### Patch Changes

- [#4307](https://github.com/statelyai/xstate/pull/4307) [`0c7b3aa3d`](https://github.com/statelyai/xstate/commit/0c7b3aa3d37a5f4930472bb5fcd7b234a66d6416) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `input` of a callback actor created with `fromCallback(...)` will now be properly restored when the actor is persisted.

## 5.0.0-beta.30

### Major Changes

- [#4299](https://github.com/statelyai/xstate/pull/4299) [`bd9a1a599`](https://github.com/statelyai/xstate/commit/bd9a1a5997cab0f56d1bb18edba17a013cf87db9) Thanks [@Andarist](https://github.com/Andarist)! - All actor snapshots now have a consistent, predictable shape containing these common properties:
  - `status`: `'active' | 'done' | 'error' | 'stopped'`
  - `output`: The output data of the actor when it has reached `status: 'done'`
  - `error`: The error thrown by the actor when it has reached `status: 'error'`
  - `context`: The context of the actor

  This makes it easier to work with actors in a consistent way, and to inspect their snapshots.

  ```ts
  const promiseActor = fromPromise(async () => {
    return 42;
  });

  // Previously number | undefined
  // Now a snapshot object with { status, output, error, context }
  const promiseActorSnapshot = promiseActor.getSnapshot();

  if (promiseActorSnapshot.status === "done") {
    console.log(promiseActorSnapshot.output); // 42
  }
  ```

## 5.0.0-beta.29

### Major Changes

- [#3282](https://github.com/statelyai/xstate/pull/3282) [`6ff9fc242`](https://github.com/statelyai/xstate/commit/6ff9fc2424022f3a01c2150dfe02e399751aef7f) Thanks [@Andarist](https://github.com/Andarist)! - Returning promises when creating a callback actor doesn't work anymore. Only cleanup functions can be returned now (or `undefined`).

- [#4281](https://github.com/statelyai/xstate/pull/4281) [`52b26fd30`](https://github.com/statelyai/xstate/commit/52b26fd303c01375c19c8efdb827aa1207a78f8b) Thanks [@Andarist](https://github.com/Andarist)! - Removed `deferEvents` from the actor options.

### Minor Changes

- [#4278](https://github.com/statelyai/xstate/pull/4278) [`f2d5ac047`](https://github.com/statelyai/xstate/commit/f2d5ac04753fc38c4f063d37a9e0320f162e755a) Thanks [@Andarist](https://github.com/Andarist)! - `self` provided to actions should now receive correct types for the snapshot and events.

## 5.0.0-beta.28

### Major Changes

- [#4270](https://github.com/statelyai/xstate/pull/4270) [`c8de2ce65`](https://github.com/statelyai/xstate/commit/c8de2ce65207df14035ef52d0b702c48fbb4ef39) Thanks [@Andarist](https://github.com/Andarist)! - All events automatically generated by XState will now be prefixed by `xstate.`. Naming scheme changed slightly as well, for example `done.invoke.*` events became `xstate.done.actor.*` events.

### Minor Changes

- [#4269](https://github.com/statelyai/xstate/pull/4269) [`2c916b835`](https://github.com/statelyai/xstate/commit/2c916b835d68274fbb3f4915a28b4cc798b94778) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actor types are now exported from `xstate`:

  ```ts
  import {
    type CallbackActorLogic,
    type ObservableActorLogic,
    type PromiseActorLogic,
    type TransitionActorLogic,
  } from "xstate";
  ```

- [#4222](https://github.com/statelyai/xstate/pull/4222) [`41822f05e`](https://github.com/statelyai/xstate/commit/41822f05e46c2b439a69fac48872a4a6efe65739) Thanks [@Andarist](https://github.com/Andarist)! - `spawn` can now benefit from the actor types. Its arguments are strongly-typed based on them.

### Patch Changes

- [#4271](https://github.com/statelyai/xstate/pull/4271) [`b8118bf4c`](https://github.com/statelyai/xstate/commit/b8118bf4c8bec8adb6b4ba20ad8a356fd9675cea) Thanks [@Andarist](https://github.com/Andarist)! - Improved type safety of `spawn`ed inline actors when the actor types are not provided explicitly. It fixes an issue with an incompatible actor being assignable to a location accepting a different actor type (like a context property).

## 5.0.0-beta.27

### Major Changes

- [#4248](https://github.com/statelyai/xstate/pull/4248) [`d02226cd2`](https://github.com/statelyai/xstate/commit/d02226cd2faaee9f469d579906012737562d0fdf) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to pass a string value directly to `invoke`. To migrate you should use the object version of `invoke`:

  ```diff
  -invoke: 'myActor'
  +invoke: { src: 'myActor' }
  ```

### Minor Changes

- [#4228](https://github.com/statelyai/xstate/pull/4228) [`824bee882`](https://github.com/statelyai/xstate/commit/824bee8820060b3cf09382f7a832f336d67a5fc7) Thanks [@Andarist](https://github.com/Andarist)! - Params of `actions` and `guards` can now be resolved dynamically

  ```ts
  createMachine({
    types: {} as {
      actions:
        { type: "greet"; params: { surname: string } } | { type: "poke" };
    },
    entry: {
      type: "greet",
      params: ({ context }) => ({
        surname: "Doe",
      }),
    },
  });
  ```

## 5.0.0-beta.26

### Minor Changes

- [#4220](https://github.com/statelyai/xstate/pull/4220) [`c67a3d3b0`](https://github.com/statelyai/xstate/commit/c67a3d3b0255b28f8da2a62ebdfe99d82b21b600) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Partial event descriptors are now type-safe:

  ```ts
  createMachine({
    types: {} as {
      events:
        | { type: "mouse.click.up"; direction: "up" }
        | { type: "mouse.click.down"; direction: "down" }
        | { type: "mouse.move" }
        | { type: "keypress" };
    },
    on: {
      "mouse.click.*": {
        actions: ({ event }) => {
          event.type;
          // 'mouse.click.up' | 'mouse.click.down'
          event.direction;
          // 'up' | 'down'
        },
      },
      "mouse.*": {
        actions: ({ event }) => {
          event.type;
          // 'mouse.click.up' | 'mouse.click.down' | 'mouse.move'
        },
      },
    },
  });
  ```

## 5.0.0-beta.25

### Minor Changes

- [#4213](https://github.com/statelyai/xstate/pull/4213) [`243d36fa8`](https://github.com/statelyai/xstate/commit/243d36fa81444dedda41885b284b87433bdd3b80) Thanks [@Andarist](https://github.com/Andarist)! - You can now define strict tags for machines:

  ```ts
  createMachine({
    types: {} as {
      tags: "pending" | "success" | "error";
    },
    // ...
  });
  ```

- [#4209](https://github.com/statelyai/xstate/pull/4209) [`e658a37f4`](https://github.com/statelyai/xstate/commit/e658a37f49f2e30309ca34761e3bd82bf9c89cfd) Thanks [@Andarist](https://github.com/Andarist)! - Allow the `TGuard` type to flow into actions. Thanks to that `choose` can benefit from strongly-typed guards.

- [#4182](https://github.com/statelyai/xstate/pull/4182) [`d34f8b102`](https://github.com/statelyai/xstate/commit/d34f8b1024dbdfa98c86c57f461cc2fceba08d39) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now specify delay types for machines:

  ```ts
  createMachine({
    types: {} as {
      delays: "one second" | "one minute";
    },
    // ...
  });
  ```

## 5.0.0-beta.24

### Minor Changes

- [#4181](https://github.com/statelyai/xstate/pull/4181) [`70bd8d06f`](https://github.com/statelyai/xstate/commit/70bd8d06fd1422bc215a06bc4e19ae7dfe0184cc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now specify guard types for machines:

  ```ts
  createMachine({
    types: {} as {
      guards:
        | {
            type: "isGreaterThan";
            params: {
              count: number;
            };
          }
        | { type: "plainGuard" };
    },
    // ...
  });
  ```

### Patch Changes

- [#4206](https://github.com/statelyai/xstate/pull/4206) [`e7b59493a`](https://github.com/statelyai/xstate/commit/e7b59493adad65570d5cb331296b4fa37ebec407) Thanks [@Andarist](https://github.com/Andarist)! - Fixed type-related issue that prevented guards `not('checkFoo')` from being used in machines.

- [#4210](https://github.com/statelyai/xstate/pull/4210) [`5d19c5a75`](https://github.com/statelyai/xstate/commit/5d19c5a755a4002dab0a82391314c090ddc3d654) Thanks [@Andarist](https://github.com/Andarist)! - Allow the types to flow from `pure` to `raise` that it returns. It now should properly raise errors on attempts to raise non-defined events and it should allow all defined events to be raised.

## 5.0.0-beta.23

### Minor Changes

- [#4180](https://github.com/statelyai/xstate/pull/4180) [`6b1646ba8`](https://github.com/statelyai/xstate/commit/6b1646ba898605021bdbbb8429417db7d967cf2a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now specify action types for machines:

  ```ts
  createMachine({
    types: {} as {
      actions: { type: "greet"; params: { name: string } };
    },
    entry: [
      {
        type: "greet",
        params: {
          name: "David",
        },
      },
      // @ts-expect-error
      { type: "greet" },
      // @ts-expect-error
      { type: "unknownAction" },
    ],
    // ...
  });
  ```

- [#4179](https://github.com/statelyai/xstate/pull/4179) [`2b7548579`](https://github.com/statelyai/xstate/commit/2b75485793a61703792764f8058ab6621a3ed442) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Output types can now be specified in the machine:

  ```ts
  const machine = createMachine({
    types: {} as {
      output: {
        result: "pass" | "fail";
        score: number;
      };
    },
    // ...
  });

  const actor = createActor(machine);

  // ...

  const snapshot = actor.getSnapshot();

  if (snapshot.output) {
    snapshot.output.result;
    // strongly typed as 'pass' | 'fail'
    snapshot.output.score;
    // strongly typed as number
  }
  ```

## 5.0.0-beta.22

### Major Changes

- [#4176](https://github.com/statelyai/xstate/pull/4176) [`2e176b0b9`](https://github.com/statelyai/xstate/commit/2e176b0b95eefddb7231f7dd40c18e3022ec9706) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `interpret(...)` function has been deprecated and renamed to `createActor(...)`:

  ```diff
  -import { interpret } from 'xstate';
  +import { createActor } from 'xstate';

  -const actor = interpret(machine);
  +const actor = createActor(machine);
  ```

## 5.0.0-beta.21

### Minor Changes

- [#4145](https://github.com/statelyai/xstate/pull/4145) [`5cc902531`](https://github.com/statelyai/xstate/commit/5cc902531477964cb614736ea628cbb3eb42309b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Significant improvements to error handling have been made:
  - Actors will no longer crash when an error is thrown in an observer (`actor.subscribe(observer)`).
  - Errors will be handled by observer's `.error()` handler:
    ```ts
    actor.subscribe({
      error: (error) => {
        // handle error
      },
    });
    ```
  - If an observer does not have an error handler, the error will be thrown in a clear stack so bug tracking services can collect it.

- [#4054](https://github.com/statelyai/xstate/pull/4054) [`a24711181`](https://github.com/statelyai/xstate/commit/a247111814d16166c847032438382f89c5c286e8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Input types can now be specified for machines:

  ```ts
  const emailMachine = createMachine({
    types: {} as {
      input: {
        subject: string;
        message: string;
      };
    },
    context: ({ input }) => ({
      // Strongly-typed input!
      emailSubject: input.subject,
      emailBody: input.message.trim(),
    }),
  });

  const emailActor = interpret(emailMachine, {
    input: {
      // Strongly-typed input!
      subject: "Hello, world!",
      message: "This is a test.",
    },
  }).start();
  ```

## 5.0.0-beta.20

### Major Changes

- [#4036](https://github.com/statelyai/xstate/pull/4036) [`e2440f0b1`](https://github.com/statelyai/xstate/commit/e2440f0b1b5bdc00aca7f412721e7dc909af1f4c) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actor types can now be specified in the `.types` property of `createMachine`:

  ```ts
  const fetcher = fromPromise(() => fetchUser());

  const machine = createMachine({
    types: {} as {
      actors: {
        src: "fetchData"; // src name (inline behaviors ideally inferred)
        id: "fetch1" | "fetch2"; // possible ids (optional)
        logic: typeof fetcher;
      };
    },
    invoke: {
      src: "fetchData", // strongly typed
      id: "fetch2", // strongly typed
      onDone: {
        actions: ({ event }) => {
          event.output; // strongly typed as { result: string }
        },
      },
      input: { foo: "hello" }, // strongly typed
    },
  });
  ```

### Minor Changes

- [#4157](https://github.com/statelyai/xstate/pull/4157) [`31eb5f8a1`](https://github.com/statelyai/xstate/commit/31eb5f8a1bc9efdc857bb4650be7d6c0f5b20ed3) Thanks [@Valkendorm](https://github.com/Valkendorm)! - Merge `sendBack` and `receive` with other properties of `fromCallback` logic creator.

  ```ts
  const callbackLogic = fromCallback(({ input, system, self, sendBack, receive }) => { ... });
  ```

## 4.38.2

### Patch Changes

- [#4159](https://github.com/statelyai/xstate/pull/4159) [`8bfbb8531`](https://github.com/statelyai/xstate/commit/8bfbb85316d305dc33b00b6e6170652fa248b20b) Thanks [@Andarist](https://github.com/Andarist)! - The `cancel` action was added to the main export:

  ```ts
  import { cancel } from "xstate";
  ```

## 5.0.0-beta.19

### Major Changes

- [#4049](https://github.com/statelyai/xstate/pull/4049) [`afc690046`](https://github.com/statelyai/xstate/commit/afc690046ce800965c132c0feda55edcf6489fc9) Thanks [@davidkpiano](https://github.com/davidkpiano)! - If context types are specified in the machine config, the `context` property will now be required:

  ```ts
  // ❌ TS error
  createMachine({
    types: {} as {
      context: { count: number };
    },
    // Missing context property
  });

  // ✅ OK
  createMachine({
    types: {} as {
      context: { count: number };
    },
    context: {
      count: 0,
    },
  });
  ```

### Minor Changes

- [#4117](https://github.com/statelyai/xstate/pull/4117) [`c7c3cb459`](https://github.com/statelyai/xstate/commit/c7c3cb4593c0e3e4943ec866d8d0729629271456) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actor logic creators now have access to `self`:

  ```ts
  const promiseLogic = fromPromise(({ self }) => { ... });

  const observableLogic = fromObservable(({ self }) => { ... });

  const callbackLogic = fromCallback((sendBack, receive, { self }) => { ... });

  const transitionLogic = fromTransition((state, event, { self }) => { ... }, ...);
  ```

## 4.38.1

### Patch Changes

- [#4130](https://github.com/statelyai/xstate/pull/4130) [`e659fac5d`](https://github.com/statelyai/xstate/commit/e659fac5d82e283e1298122814763c59af9a2375) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `pure(...)` action creator is now properly typed so that it allows function actions:

  ```ts
  actions: pure(() => [
    // now allowed!
    (context, event) => { ... }
  ])
  ```

## 5.0.0-beta.18

### Patch Changes

- [#4138](https://github.com/statelyai/xstate/pull/4138) [`461e3983a`](https://github.com/statelyai/xstate/commit/461e3983a0e9d51c43a4b0e7370354b7dea24e5f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed missing `.mjs` proxy files for condition-based builds.

## 5.0.0-beta.17

### Major Changes

- [#4127](https://github.com/statelyai/xstate/pull/4127) [`cdaddc266`](https://github.com/statelyai/xstate/commit/cdaddc2667f9021cd9452206aab1227d5a5c229c) Thanks [@Andarist](https://github.com/Andarist)! - IDs for delayed events are no longer derived from event types so this won't work automatically:

  ```ts
  entry: raise({ type: "TIMER" }, { delay: 200 });
  exit: cancel("TIMER");
  ```

  Please use explicit IDs:

  ```ts
  entry: raise({ type: "TIMER" }, { delay: 200, id: "myTimer" });
  exit: cancel("myTimer");
  ```

- [#4127](https://github.com/statelyai/xstate/pull/4127) [`cdaddc266`](https://github.com/statelyai/xstate/commit/cdaddc2667f9021cd9452206aab1227d5a5c229c) Thanks [@Andarist](https://github.com/Andarist)! - All builtin action creators (`assign`, `sendTo`, etc) are now returning _functions_. They exact shape of those is considered an implementation detail of XState and users are meant to only pass around the returned values.

### Patch Changes

- [#4123](https://github.com/statelyai/xstate/pull/4123) [`b13bfcb08`](https://github.com/statelyai/xstate/commit/b13bfcb081ba3c7216159b90999ddd90448024f1) Thanks [@Andarist](https://github.com/Andarist)! - Removed the ability to configure transitions using arrays:

  ```ts
  createMachine({
    on: [{ event: "FOO", target: "#id" }],
    // ...
  });
  ```

  Only regular object-based configs will be supported from now on:

  ```ts
  createMachine({
    on: {
      FOO: "#id",
    },
    // ...
  });
  ```

## 5.0.0-beta.16

### Major Changes

- [#4119](https://github.com/statelyai/xstate/pull/4119) [`fd2280f4e`](https://github.com/statelyai/xstate/commit/fd2280f4ee2b8be4f8e079f492551aef488604fb) Thanks [@Andarist](https://github.com/Andarist)! - Removed the deprecated `send` action creator. Please use `sendTo` when sending events to other actors or `raise` when sending to itself.

## 5.0.0-beta.15

### Patch Changes

- [#4080](https://github.com/statelyai/xstate/pull/4080) [`94526df03`](https://github.com/statelyai/xstate/commit/94526df034bb83fa88d6751a317e9964f83f54cd) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `machine.options` property has been renamed to `machine.implementations`

- [#4078](https://github.com/statelyai/xstate/pull/4078) [`43fcdecf2`](https://github.com/statelyai/xstate/commit/43fcdecf27106370745404be0d9878dd69faf9a3) Thanks [@Andarist](https://github.com/Andarist)! - Fixed spawned actors cleanup when multiple actors were spawned without explicit IDs assigned to them.

- [#4083](https://github.com/statelyai/xstate/pull/4083) [`163528529`](https://github.com/statelyai/xstate/commit/163528529d7887b093b308c1f92911f025f437c7) Thanks [@Andarist](https://github.com/Andarist)! - Remove `State['changed']`. A new instance of `State` is being created if there are matching transitions for the received event. If there are no matching transitions then the current state is being returned.

- [#4064](https://github.com/statelyai/xstate/pull/4064) [`047897265`](https://github.com/statelyai/xstate/commit/04789726500e97d0a0a63681fc7abf66f97195b3) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Guard objects can now reference other guard objects:

  ```ts
  const machine = createMachine(
    {
      initial: "home",
      states: {
        home: {
          on: {
            NEXT: {
              target: "success",
              guard: "hasSelection",
            },
          },
        },
        success: {},
      },
    },
    {
      guards: {
        // `hasSelection` is a guard object that references the `stateIn` guard
        hasSelection: stateIn("selected"),
      },
    },
  );
  ```

## 4.38.0

### Minor Changes

- [#4098](https://github.com/statelyai/xstate/pull/4098) [`ae7691811`](https://github.com/statelyai/xstate/commit/ae7691811d0ac92294532ce1e5ede3898ecffbc7) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `log`, `pure`, `choose`, and `stop` actions were added to the main export:

  ```ts
  import { log, pure, choose, stop } from "xstate";
  ```

## 5.0.0-beta.14

### Major Changes

- [#4018](https://github.com/statelyai/xstate/pull/4018) [`c59bb6a72`](https://github.com/statelyai/xstate/commit/c59bb6a7231c8adff552e76fc1ca4af5b36de927) Thanks [@Andarist](https://github.com/Andarist)! - `machine.initialState` has been removed, you can use `machine.getInitialState(...)` instead

- [#4018](https://github.com/statelyai/xstate/pull/4018) [`c59bb6a72`](https://github.com/statelyai/xstate/commit/c59bb6a7231c8adff552e76fc1ca4af5b36de927) Thanks [@Andarist](https://github.com/Andarist)! - `machine.transition(...)` and `machine.getInitialState(...)` require now an `actorContext` argument

- [#4063](https://github.com/statelyai/xstate/pull/4063) [`e1f633ac9`](https://github.com/statelyai/xstate/commit/e1f633ac9f9998f5f2f07382eecd7defd6f6eba5) Thanks [@Andarist](https://github.com/Andarist)! - Removed `State['transitions']`.

- [#4018](https://github.com/statelyai/xstate/pull/4018) [`c59bb6a72`](https://github.com/statelyai/xstate/commit/c59bb6a7231c8adff552e76fc1ca4af5b36de927) Thanks [@Andarist](https://github.com/Andarist)! - `machine.transition` no longer accepts state values. You have to resolve the state value to a `State` before passing it to `machine.transition`

- [#4041](https://github.com/statelyai/xstate/pull/4041) [`50fe8cdd4`](https://github.com/statelyai/xstate/commit/50fe8cdd4114e77c104520f9c89d471cf2173dfb) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Instances of "behavior" in the codebase have been replaced with "actor logic".

- [#4055](https://github.com/statelyai/xstate/pull/4055) [`eb7c8b387`](https://github.com/statelyai/xstate/commit/eb7c8b387930644bffadb2fa2fb8546aee09eb88) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `system` can now be accessed in all available actor logic creator functions:

  ```ts
  fromPromise(({ system }) => { ... });

  fromTransition((state, event, { system }) => { ... });

  fromObservable(({ system }) => { ... });

  fromEventObservable(({ system }) => { ... });

  fromCallback((sendBack, receive, { system }) => { ... });
  ```

- [#4062](https://github.com/statelyai/xstate/pull/4062) [`28603a07f`](https://github.com/statelyai/xstate/commit/28603a07ff8d8d8550927bebf5a0a0a9870bf172) Thanks [@Andarist](https://github.com/Andarist)! - Removed `State['event']`.

- [#4059](https://github.com/statelyai/xstate/pull/4059) [`bbea3bc4d`](https://github.com/statelyai/xstate/commit/bbea3bc4d39c36b642d15fe4116635d592a2c5a9) Thanks [@Andarist](https://github.com/Andarist)! - Removed `State['actions']`. Actions are considered to be a side-effect of a transition, things that happen in the moment and are not meant to be persisted beyond that.

## 5.0.0-beta.13

### Patch Changes

- [#4033](https://github.com/statelyai/xstate/pull/4033) [`9cb7cb51a`](https://github.com/statelyai/xstate/commit/9cb7cb51a0ce577d2de508aedf3773d4f80f9d46) Thanks [@Andarist](https://github.com/Andarist)! - Fixed generated TS declaration files to not include `.ts` extensions in the import/export statements.

## 5.0.0-beta.12

### Major Changes

- [#3990](https://github.com/statelyai/xstate/pull/3990) [`fe6db147a`](https://github.com/statelyai/xstate/commit/fe6db147a1d7c1555699ded8d37ed8cd46f7a982) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now add a `systemId` to spawned actors to reference them anywhere in the system.

  ```ts
  const machine = createMachine({
    // ...
    context: ({ spawn }) => ({
      actorRef: spawn(
        createMachine({
          // ...
        }),
        { systemId: "actorRef" },
      ),
    }),
  });
  ```

- [#3991](https://github.com/statelyai/xstate/pull/3991) [`98db493e4`](https://github.com/statelyai/xstate/commit/98db493e44a1aaddc74615d600a01472266679a5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `actor.onDone(...)` method is removed. Use `actor.subscribe({ complete() {... } })` instead.

  ```diff
  - actor.onDone(() => { ... })
  + actor.subscribe({
  +  complete() {
  +    // ...
  +  }
  +})
  ```

## 5.0.0-beta.11

### Patch Changes

- [#4020](https://github.com/statelyai/xstate/pull/4020) [`7898731b5`](https://github.com/statelyai/xstate/commit/7898731b5738ce73a7441d528b5920c946d33b5f) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `fromEventObservable` actor logic creator now accepts `input`:

  ```ts
  const machine = createMachine({
    invoke: {
      src: fromEventObservable(({ input }) => /* ... */),
      input: {
        foo: 'bar'
      }
    }
  });
  ```

## 5.0.0-beta.10

### Major Changes

- [#3971](https://github.com/statelyai/xstate/pull/3971) [`d0ba42ca9`](https://github.com/statelyai/xstate/commit/d0ba42ca9f60e15fcb08d1b3ee33f5161dc44903) Thanks [@Andarist](https://github.com/Andarist)! - `_event` has been removed from all APIs and types. It was a wrapper structure containing the `event` that users were using directly.

## 5.0.0-beta.9

### Patch Changes

- [#3981](https://github.com/statelyai/xstate/pull/3981) [`a225a474c`](https://github.com/statelyai/xstate/commit/a225a474c7f8ff6f1ea2aa8535a5e58a36e26dc9) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with a referenced action responding to an initial raised event being called with init event

## 4.37.2

### Patch Changes

- [#3972](https://github.com/statelyai/xstate/pull/3972) [`2b9583a63`](https://github.com/statelyai/xstate/commit/2b9583a63c9089103365bad9419bd4a1edd43556) Thanks [@Andarist](https://github.com/Andarist)! - The "Some implementations missing" type-level error will now mention what implementations are missing.

## 5.0.0-beta.8

### Major Changes

- [#898](https://github.com/statelyai/xstate/pull/898) [`26986f417`](https://github.com/statelyai/xstate/commit/26986f4178d34ce3f74209e89006337cc1c10dbc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Sending a string event to `actor.send('some string')` will now throw a proper error message.

- [#3957](https://github.com/statelyai/xstate/pull/3957) [`423c5ab72`](https://github.com/statelyai/xstate/commit/423c5ab72f1ad7f510f94a5b4b5f98e5e8540d0e) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The machine `.schema` property is now `.types`:

  ```ts
  const machine = createMachine({
    // schema: { ... }
    types: {} as {
      context: { ... };
      events: { ... };
      // ...
    }
  });
  ```

  And the `.tsTypes` property is now `.types.typegen`:

  ```ts
  const machine = createMachine({
    // tsTypes: { ... }
    types: {} as {
      typegen: {};
      context: { ... };
      events: { ... };
      // ...
    }
  });
  ```

- [#3968](https://github.com/statelyai/xstate/pull/3968) [`eecb31b8f`](https://github.com/statelyai/xstate/commit/eecb31b8f43efc4580887ad850336ea74cfba537) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `createEmptyActor()` function has been added to make it easier to create actors that do nothing ("empty" actors). This is useful for testing, or for some integrations such as `useActor(actor)` in `@xstate/react` that require an actor:

  ```jsx
  import { createEmptyActor } from "xstate";

  const SomeComponent = (props) => {
    // props.actor may be undefined
    const [state, send] = useActor(props.actor ?? createEmptyActor());

    // ...
  };
  ```

- [#3966](https://github.com/statelyai/xstate/pull/3966) [`61db63bf4`](https://github.com/statelyai/xstate/commit/61db63bf44edf0efe4774ebdec29244d7d024381) Thanks [@davidkpiano](https://github.com/davidkpiano)! - You can now import the following from `xstate`:

  ```js
  import {
    // actions
    // sendTo (removed)
    pure,

    // interpret helpers
    waitFor,

    // actor functions
    fromPromise,
    fromObservable,
    fromCallback,
    fromEventObservable,
    fromTransition,

    // guard functions
    stateIn,
    not,
    and,
    or
  }
  ```

  The `send` action was removed from exports; use `sendTo(...)` or `raise(...)` instead.

### Patch Changes

- [#3959](https://github.com/statelyai/xstate/pull/3959) [`ead287257`](https://github.com/statelyai/xstate/commit/ead28725741c99c6282bd8ab1b7c12818bd66865) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Unresolved promises will now be properly persisted. The current behavior is to restart a promise that is unresolved.

## 5.0.0-beta.7

### Major Changes

- [#3900](https://github.com/statelyai/xstate/pull/3900) [`7d1a8ff09`](https://github.com/statelyai/xstate/commit/7d1a8ff097dc96526e4aba3700d34934133e6eeb) Thanks [@Andarist](https://github.com/Andarist)! - `external` property on transitions has been renamed to `reenter`

## 5.0.0-alpha.6

### Major Changes

- [#3952](https://github.com/statelyai/xstate/pull/3952) [`ec300837e`](https://github.com/statelyai/xstate/commit/ec300837e7665057b0edf8f3728319ca509ed801) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The output data on final states is now specified as `.output` instead of `.data`:

  ```diff
  const machine = createMachine({
    // ...
    states: {
      // ...
      success: {
  -     data: { message: 'Success!' }
  +     output: { message: 'Success!' }
      }
    }
  })
  ```

- [#2881](https://github.com/statelyai/xstate/pull/2881) [`2f45343c5`](https://github.com/statelyai/xstate/commit/2f45343c5a8984dd92ee6b2ee6fcf90efaee264f) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Target resolution improvements: targeting sibling nodes from the root is no longer valid, since the root node has no siblings:

  ```diff
  createMachine({
    id: 'direction',
    initial: 'left',
    states: {
      left: {},
      right: {}
    },
    on: {
  -   LEFT_CLICK: 'left',
  +   LEFT_CLICK: '.left'
    }
  });
  ```

## 5.0.0-alpha.5

### Major Changes

- [#3926](https://github.com/statelyai/xstate/pull/3926) [`f9f692b2b`](https://github.com/statelyai/xstate/commit/f9f692b2b7f51311a41d6de13037c61bbcb9b7c2) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Restored state will no longer contain actions, since they are assumed to have already been executed. Actions will not be replayed.

  If you want to replay actions when restoring state, it is recommended to use an event sourcing approach.

## 5.0.0-alpha.4

### Major Changes

- [#3950](https://github.com/statelyai/xstate/pull/3950) [`e5ee0a1e8`](https://github.com/statelyai/xstate/commit/e5ee0a1e8da3487c405021901e0642f773a7e75e) Thanks [@Andarist](https://github.com/Andarist)! - Actions are no longer called with `state`

## 5.0.0-alpha.3

### Major Changes

- [#3939](https://github.com/statelyai/xstate/pull/3939) [`91bc6fdd5`](https://github.com/statelyai/xstate/commit/91bc6fdd505fb519dce5cb1b72760de43263de26) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Action/actor/delay/guard arguments are now consolidated into a single object argument. This is a breaking change for all of those things that are called with arguments.

  ```diff
  assign({
  - count: (context, event) => {
  + count: ({ context, event }) => {
      return context.count + event.value;
    }
  })
  ```

- [#3939](https://github.com/statelyai/xstate/pull/3939) [`91bc6fdd5`](https://github.com/statelyai/xstate/commit/91bc6fdd505fb519dce5cb1b72760de43263de26) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Guard arguments are now consolidated into a single object argument. This is a breaking change for all guards that are called with arguments.

  ```diff
  - guard: (context, event) => {
  + guard: ({ context, event }) => {
    return context.count + event.value > 10;
  }
  ```

## 5.0.0-alpha.2

### Major Changes

- [#3837](https://github.com/statelyai/xstate/pull/3837) [`61553600b`](https://github.com/statelyai/xstate/commit/61553600b5f32b501a26e3d69a224eeab8d940f7) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actors are now always part of a "system", which is a collection of actors that can communicate with each other. Systems are implicitly created, and can be used to get and set references to any actor in the system via the `key` prop:

  ```js
  const machine = createMachine({
    // ...
    invoke: {
      src: emailMachine,
      // Registers `emailMachine` as `emailer` on the system
      key: "emailer",
    },
  });
  ```

  ```js
  const machine = createMachine({
    // ...
    entry: assign({
      emailer: (ctx, ev, { spawn }) => spawn(emailMachine, { key: "emailer" }),
    }),
  });
  ```

  Any invoked/spawned actor that is part of a system will be able to reference that actor:

  ```js
  const anotherMachine = createMachine({
    // ...
    entry: sendTo(
      (ctx, ev, { system }) => {
        return system.get("emailer");
      },
      { type: "SEND_EMAIL", subject: "Hello", body: "World" },
    ),
  });
  ```

  Each top-level `interpret(...)` call creates a separate implicit system. In this example example, `actor1` and `actor2` are part of different systems and are unrelated:

  ```js
  // Implicit system
  const actor1 = interpret(machine).start();

  // Another implicit system
  const actor2 = interpret(machine).start();
  ```

- [#3911](https://github.com/statelyai/xstate/pull/3911) [`d638a0001`](https://github.com/statelyai/xstate/commit/d638a0001d3e073e8c8d0414003b42fba74ad04a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `self` actor reference is now available in all action metas. This makes it easier to reference the "self" `ActorRef` so that actions such as `sendTo` can include it in the event payload:

  ```ts
  // Sender
  actions: sendTo('somewhere', (ctx, ev, { self }) => ({
    type: 'EVENT',
    ref: self
  })),

  // ...

  // Responder
  actions: sendTo((ctx, ev) => ev.ref, ...)
  ```

- [#3743](https://github.com/statelyai/xstate/pull/3743) [`30c561e94`](https://github.com/statelyai/xstate/commit/30c561e94f0dde770a2f73a656ba295f1686ef19) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Restoring persisted state is now done by passing the state into the `state: ...` property of the `interpret` options argument:

  ```diff
  -interpret(machine).start(state);
  +interpret(machine, { state }).start();
  ```

  The persisted state is obtained from an actor by calling `actor.getPersistedState()`:

  ```ts
  const actor = interpret(machine).start();

  const persistedState = actor.getPersistedState();

  // ...

  const restoredActor = interpret(machine, {
    state: persistedState,
  }).start();
  ```

- [#3889](https://github.com/statelyai/xstate/pull/3889) [`b394cf188`](https://github.com/statelyai/xstate/commit/b394cf18885e687910c62f03192952081b1548a5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Autoforwarding events is no longer supported and the `autoForward` property has been removed.

  Instead of autoforwarding, events should be explicitly sent to actors:

  ```diff
  invoke: {
    id: 'child',
    src: 'someSrc',
  - autoForward: true
  },
  // ...
  on: {
    // ...
  + EVENT_TO_FORWARD: {
  +   actions: sendTo('child', (_, event) => event)
  + }
  }
  ```

- [#3815](https://github.com/statelyai/xstate/pull/3815) [`66bc88a68`](https://github.com/statelyai/xstate/commit/66bc88a687482132d179aafd0ac09d1e890e3b04) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `interpret(...)` function now accepts `input` in the second argument, which passes input data in the `"xstate.init"` event:

  ```js
  const greetMachine = createMachine({
    context: ({ input }) => ({
      greeting: `Hello ${input.name}!`,
    }),
    entry: (_, event) => {
      event.type; // 'xstate.init'
      event.input; // { name: 'David' }
    },
    // ...
  });

  const actor = interpret(greetMachine, {
    // Pass input data to the machine
    input: { name: "David" },
  }).start();
  ```

- [#3743](https://github.com/statelyai/xstate/pull/3743) [`30c561e94`](https://github.com/statelyai/xstate/commit/30c561e94f0dde770a2f73a656ba295f1686ef19) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Invoked actors can now be deeply persisted and restored. When the persisted state of an actor is obtained via `actor.getPersistedState()`, the states of all invoked actors are also persisted, if possible. This state can be restored by passing the persisted state into the `state: ...` property of the `interpret` options argument:

  ```diff
  -interpret(machine).start(state);
  +interpret(machine, { state }).start();
  ```

- [#3915](https://github.com/statelyai/xstate/pull/3915) [`9e18af130`](https://github.com/statelyai/xstate/commit/9e18af13057faf0671c77400d710de3433ebfde5) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `actor.onTransition(...)` method has been removed in favor of `.subscribe(...)`

  ```diff
   const actor = interpret(machine)
  -  .onTransition(...)
  -  .start();
  +actor.subscribe(...);
  +actor.start();
  ```

- [#3877](https://github.com/statelyai/xstate/pull/3877) [`1269470bd`](https://github.com/statelyai/xstate/commit/1269470bd9bf35d2020b36ddd47b722be5cd0ef6) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Observing an actor via `actor.subscribe(...)` no longer immediately receives the current snapshot. Instead, the current snapshot can be read from `actor.getSnapshot()`, and observers will receive snapshots only when a transition in the actor occurs.

  ```ts
  const actor = interpret(machine);
  actor.start();

  // Late subscription; will not receive the current snapshot
  actor.subscribe((state) => {
    // Only called when the actor transitions
    console.log(state);
  });

  // Instead, current snapshot can be read at any time
  console.log(actor.getSnapshot());
  ```

- [#3878](https://github.com/statelyai/xstate/pull/3878) [`bb9103714`](https://github.com/statelyai/xstate/commit/bb9103714c72aa4d60cfeef5b1c5a58b5720c2dc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actors can no longer be stopped directly by calling ~~`actor.stop()`~~. They can only be stopped from its parent internally (which might happen when you use `stop` action or automatically when a machine leaves the invoking state). The root actor can still be stopped since it has no parent.

- [#3884](https://github.com/statelyai/xstate/pull/3884) [`aa80811e5`](https://github.com/statelyai/xstate/commit/aa80811e508c574954b894317477a35a9e7a341e) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Custom action objects and guard objects are now expected to put extra parameters on the `params` property:

  ```diff
  actions: {
    type: 'sendMessage',
  - message: 'hello'
  + params: {
  +   message: 'hello'
  + }
  }
  guard: {
    type: 'exists',
  - prop: 'user'
  + params: {
  +   prop: 'user'
  + }
  }
  ```

- [#3924](https://github.com/statelyai/xstate/pull/3924) [`c4e58c88d`](https://github.com/statelyai/xstate/commit/c4e58c88d04da0c2255431b2c6d6dd98b1f9ba2d) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `fromReducer(...)` function is now called `fromTransition(...)`.

- [#3890](https://github.com/statelyai/xstate/pull/3890) [`326937415`](https://github.com/statelyai/xstate/commit/326937415f20a7e1020832f09a1d30f3b379fd46) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `state._sessionid` property has been removed. It should be obtained directly from the actor: `actor.sessionId`.

- [#3756](https://github.com/statelyai/xstate/pull/3756) [`67d576190`](https://github.com/statelyai/xstate/commit/67d57619015803a6a7cf9f3b6dd98c10c064faff) Thanks [@Andarist](https://github.com/Andarist)! - All transitions became internal by default. The style of the `target` pattern (`.child`, `sibling`, `#id`) has now no effect on the transition type.

  Internal transitions don't reenter their source state when the target lies within it. You can still create external transitions (ones that reenter the source state under the mentioned circumstances) by explicitly setting `external: true` on the given transition.

## 4.37.1

### Patch Changes

- [#3913](https://github.com/statelyai/xstate/pull/3913) [`1c1874657`](https://github.com/statelyai/xstate/commit/1c187465797cd687f311d5a2e18c91738d17f194) Thanks [@Andarist](https://github.com/Andarist)! - Fixed `forwardTo`, `escalate` and `sendUpdate` to be compatible with required action types

## 4.37.0

### Minor Changes

- [#3835](https://github.com/statelyai/xstate/pull/3835) [`431472082`](https://github.com/statelyai/xstate/commit/431472082f8b644da9f519931207aa994052517f) Thanks [@with-heart](https://github.com/with-heart)! - The new `TagsFrom` helper type extracts the type of `tags` from a state machine when typegen is enabled:

  ```ts
  const machine = createMachine({
    // `tags` attached to machine via typegen
    tsTypes: {} as import("./machine.typegen").Typegen0,
    tags: ["a", "b"],
    states: {
      idle: { tags: "c" },
    },
  });

  type Tags = TagsFrom<typeof machine>; // 'a' | 'b' | 'c'
  ```

  If typegen is not enabled, `TagsFrom` returns `string`:

  ```ts
  const machine = createMachine({
    tags: ["a", "b"],
    states: {
      idle: { tags: "c" },
    },
  });

  type Tags = TagsFrom<typeof machine>; // string
  ```

### Patch Changes

- [#3855](https://github.com/statelyai/xstate/pull/3855) [`02012c2be`](https://github.com/statelyai/xstate/commit/02012c2be12f89aac43479b30571688496d8f1b3) Thanks [@Andarist](https://github.com/Andarist)! - Fixed event type narrowing in some of the builtin actions.

## 4.36.0

### Minor Changes

- [#3393](https://github.com/statelyai/xstate/pull/3393) [`430986cdf`](https://github.com/statelyai/xstate/commit/430986cdf9ae6919abc9219caeabbf695e96895a) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Deprecated `send()` action creator. Instead of that, you can use `sendTo()` to send events to other actors and `raise()` to send events to the "self" actor.

- [#3802](https://github.com/statelyai/xstate/pull/3802) [`8743ad0bd`](https://github.com/statelyai/xstate/commit/8743ad0bd6683029a17bec7e1c163ee9a221a276) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a class of inference problems for our builtin actions (`assign`, `sendTo`, etc).

- [#3694](https://github.com/statelyai/xstate/pull/3694) [`fd589055b`](https://github.com/statelyai/xstate/commit/fd589055bdd92df91bb354471d17b3cda703658f) Thanks [@Andarist](https://github.com/Andarist)! - All actions received a new generic: `TExpressionEvent`. To type things more correctly and allow TS to infer things better we need to distinguish between all events accepted by a machine (`TEvent`) and the event type that actions are "called" with (`TExpressionEvent`).

  It's best to rely on type inference so you shouldn't have to specify this generic manually all over the place.

### Patch Changes

- [#3818](https://github.com/statelyai/xstate/pull/3818) [`2d8d84fd8`](https://github.com/statelyai/xstate/commit/2d8d84fd839b520d73653dba9eba93c9c1cb2249) Thanks [@Andarist](https://github.com/Andarist)! - Fixed inference for `assign` using `PropertyAssigner`, like here:

  ```ts
  actions: assign({
    counter: 0,
    delta: (ctx, ev) => ev.delta,
  });
  ```

## 4.35.4

### Patch Changes

- [#3801](https://github.com/statelyai/xstate/pull/3801) [`10d0ba76a`](https://github.com/statelyai/xstate/commit/10d0ba76a1e35e7a58d24496caa57da6c28f6c64) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not clearing registered interpreters when their machines reached final states.

## 4.35.3

### Patch Changes

- [#3783](https://github.com/statelyai/xstate/pull/3783) [`b68f0e8bf`](https://github.com/statelyai/xstate/commit/b68f0e8bf0d097f5cb249bd3ddfd5553c1bcc028) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `EmittedFrom` sometimes not being able to infer the snapshot types from machines.

## 5.0.0-alpha.1

### Major Changes

- [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `interpreter.onStop(...)` method has been removed. Use an observer instead via `interpreter.subscribe({ complete() { ... } })` instead.

* [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `.send(...)` method on `interpreter.send(...)` now requires the first argument (the event to send) to be an _object_; that is, either:
  - an event object (e.g. `{ type: 'someEvent' }`)
  - an SCXML event object.

  The second argument (payload) is no longer supported, and should instead be included within the object:

  ```diff
  -actor.send('SOME_EVENT')
  +actor.send({ type: 'SOME_EVENT' })

  -actor.send('EVENT', { some: 'payload' })
  +actor.send({ type: 'EVENT', some: 'payload' })
  ```

- [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Reading the initial state from an actor via `actor.initialState` is removed. Use `actor.getInitialState()` instead.

* [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `matchState(...)` helper function is removed.

- [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `strict: true` option for machine config has been removed.

* [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `interpreter.onError(...)` method has been removed. Use `interpreter.subscribe({ error(err) => { ... } })` instead.

- [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `Interpreter['off']` method has been removed.

* [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `.nextState` method has been removed from the `Interpreter`. `State#can` can be used to check if sending a particular event would lead to a state change.

- [#3187](https://github.com/statelyai/xstate/pull/3187) [`c800dec47`](https://github.com/statelyai/xstate/commit/c800dec472da9fa9427fdb4b081406fadf68c6ad) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `createModel()` function has been removed in favor of relying on strong types in the machine configuration.

* [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `sync` option has been removed from `invoke` and `spawn`.

### Minor Changes

- [#3727](https://github.com/statelyai/xstate/pull/3727) [`5fb3c683d`](https://github.com/statelyai/xstate/commit/5fb3c683d9a9bdc06637b3a13a5b575059aebadd) Thanks [@Andarist](https://github.com/Andarist)! - `exports` field has been added to the `package.json` manifest. It limits what files can be imported from a package - it's no longer possible to import from files that are not considered to be a part of the public API.

### Patch Changes

- [#3455](https://github.com/statelyai/xstate/pull/3455) [`ec39214c8`](https://github.com/statelyai/xstate/commit/ec39214c8eba11d75f6af72bae51ddb65ce003a0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Fixed an issue with inline actions not being correctly executed when there was an equally named action provided through the `implementations` argument.

* [#3487](https://github.com/statelyai/xstate/pull/3487) [`1b6e3dfb8`](https://github.com/statelyai/xstate/commit/1b6e3dfb89bda2dde3f6d28a3404cbe4f5114ade) Thanks [@Andarist](https://github.com/Andarist), [@davidkpiano](https://github.com/davidkpiano)! - Make it impossible to exit a root state. For example, this means that root-level transitions specified as external transitions will no longer restart root-level invocations. See [#3072](https://github.com/statelyai/xstate/issues/3072) for more details.

- [#3389](https://github.com/statelyai/xstate/pull/3389) [`aa8f5d5fd`](https://github.com/statelyai/xstate/commit/aa8f5d5fdd3b87e0cef7b4ba2d315a0c9260810d) Thanks [@Andarist](https://github.com/Andarist)! - Fixed the declared signature of one of the `StateMachine`'s methods to avoid using a private name `this`. This makes it possible to emit correct `.d.ts` for the associated file.

* [#3374](https://github.com/statelyai/xstate/pull/3374) [`a990f0ed1`](https://github.com/statelyai/xstate/commit/a990f0ed19e3b69cbfaa7d36c1b5bcf4c36daea4) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with actors not being reinstantiated correctly when an actor with the same ID was first stopped and then invoked/spawned again in the same microstep.

- [#3390](https://github.com/statelyai/xstate/pull/3390) [`7abc41759`](https://github.com/statelyai/xstate/commit/7abc417592ff9ec239c82410d0ec17dc93f6ba00) Thanks [@Andarist](https://github.com/Andarist)! - Added back UMD builds. Please note that XState now comes with multiple entrypoints and you might need to load all of them (`XState`, `XStateActions`, `XStateGuards`, etc.). It's also worth mentioning that those bundles don't reference each other so they don't actually share any code and some code might be duplicated between them.

## 4.35.2

### Patch Changes

- [#3745](https://github.com/statelyai/xstate/pull/3745) [`8cc70d27e`](https://github.com/statelyai/xstate/commit/8cc70d27eb927b92603c9643a69351e6168073a6) Thanks [@viglucci](https://github.com/viglucci)! - Fix types to allow for string state name in service onDone/onError config

## 4.35.1

### Patch Changes

- [#3713](https://github.com/statelyai/xstate/pull/3713) [`96052976a`](https://github.com/statelyai/xstate/commit/96052976a0d498672b81d1b4e12f589c1e78dfad) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that prevented events sent from the exit actions of the invoking state to be delivered to the invoked actor (when leaving that state).

## 4.35.0

### Minor Changes

- [#3607](https://github.com/statelyai/xstate/pull/3607) [`f95180510`](https://github.com/statelyai/xstate/commit/f951805103937205992f52ba7ae84a1b8d6b11c1) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `createModel(...)` function is now marked as deprecated, as it will be removed in XState version 5. It is recommended to use [Typegen](https://stately.ai/blog/introducing-typescript-typegen-for-xstate) instead.

### Patch Changes

- [#3677](https://github.com/statelyai/xstate/pull/3677) [`a2ecf97ca`](https://github.com/statelyai/xstate/commit/a2ecf97cab7587946e947146c8bc3138393a55bf) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with targeted ancestors not being correctly exited when reented during external transitions.

- [#3623](https://github.com/statelyai/xstate/pull/3623) [`163c25562`](https://github.com/statelyai/xstate/commit/163c25562db20b335540d1342a38a4a12343a299) Thanks [@arromeo](https://github.com/arromeo)! - Fixed an issue with external transitions targeting ancestor states. In such a case, `entry` actions were incorrectly called on the states between the source state and the target state for states that were not reentered within this transition.

- [#3677](https://github.com/statelyai/xstate/pull/3677) [`a2ecf97ca`](https://github.com/statelyai/xstate/commit/a2ecf97cab7587946e947146c8bc3138393a55bf) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with the _active_ descendants of the targeted ancestor not being correctly reentered during external transitions.

- [#3545](https://github.com/statelyai/xstate/pull/3545) [`b9995f0`](https://github.com/statelyai/xstate/commit/b9995f0844bbbff0c813fee020935dfd7562184b) Thanks [@with-heart](https://github.com/with-heart)! - Updated `pure` action types to allow action `type` strings to be returned in the array.

  ```ts
  const machine = createMachine(
    {
      entry: ["doStuff"],
    },
    {
      actions: {
        doStuff: pure(() => ["someAction"]),
        someAction: () => console.log("executed by doStuff"),
      },
    },
  );
  ```

  Returning action `type` strings were already handled by `xstate` and the types now correctly reflect that.

- [#3666](https://github.com/statelyai/xstate/pull/3666) [`5e0808eb4`](https://github.com/statelyai/xstate/commit/5e0808eb440f77b8404db6676401849053cfcfd8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The warning for the `predictableActionArguments` setting has been improved to only warn if it is absent. You can disable the warning by setting `predictableActionArguments: false`. It's still recommended to set it to `true` though.

## 4.34.0

### Minor Changes

- [#3588](https://github.com/statelyai/xstate/pull/3588) [`a4c8ead99`](https://github.com/statelyai/xstate/commit/a4c8ead9963f5e9097896ba0fdc1cdcc0acfd621) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The actions `raise` and `sendTo` can now be imported directly from `xstate`:

  ```js
  import { raise, sendTo } from "xstate";

  // ...
  ```

### Patch Changes

- [#3599](https://github.com/statelyai/xstate/pull/3599) [`333f803f9`](https://github.com/statelyai/xstate/commit/333f803f96bae8ecb9a686160c0daca493f9979b) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a regression that has caused `machine.getInitialState(value)` to not follow always transitions correctly.

## 4.33.6

### Patch Changes

- [#3571](https://github.com/statelyai/xstate/pull/3571) [`6fdaae710`](https://github.com/statelyai/xstate/commit/6fdaae710e0c29e3d8ec4d694ba525d7bdb27484) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Reading state directly from ~~`someService.state`~~ is deprecated. Use `someService.getSnapshot()` instead.

- [#3555](https://github.com/statelyai/xstate/pull/3555) [`4c13b3faf`](https://github.com/statelyai/xstate/commit/4c13b3fafbdabeac6a773d0b73a63b705b3eb775) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `sendTo(actorName, event)` action creator now accepts a string `actorName`.

## 4.33.5

### Patch Changes

- [#3559](https://github.com/statelyai/xstate/pull/3559) [`ddbc9bc5c`](https://github.com/statelyai/xstate/commit/ddbc9bc5c5f0e1cc597468c5f8ae32c8931b368d) Thanks [@Andarist](https://github.com/Andarist)! - Fixed minor compatibility issues with TypeScript 4.8 in the codebase. This fixes the typechecking with TypeScript 4.8 in projects that don't use `skipLibCheck: true`.

- [#3563](https://github.com/statelyai/xstate/pull/3563) [`e3c7a9caf`](https://github.com/statelyai/xstate/commit/e3c7a9caf025e37d2e2106abff05628abbc8dd4a) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not executing actions in response to received **batched** events when using `predictableActionArguments`.

- [#3520](https://github.com/statelyai/xstate/pull/3520) [`95a6a06d0`](https://github.com/statelyai/xstate/commit/95a6a06d0041d0201cf66ab8962fb8769187584b) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a runtime crash when sending multiple events as an array to a service. It is not recommended to use this feature though as it will be removed in the next major version.

## 4.33.4

### Patch Changes

- [#3549](https://github.com/statelyai/xstate/pull/3549) [`768c4e938`](https://github.com/statelyai/xstate/commit/768c4e938d1f33b570d56f6c7f1ef454714c4b34) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not being able to send events to initially started child actors when using `predictableActionArguments`.

## 4.33.3

### Patch Changes

- [#3540](https://github.com/statelyai/xstate/pull/3540) [`121fad172`](https://github.com/statelyai/xstate/commit/121fad172560f26c9374582c65a48bbe540f5c6e) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue that caused `invoke`d actors to be created before resolving `assign` actions from `entry` of the same state when using `predictableActionArguments` flag.

- [#3541](https://github.com/statelyai/xstate/pull/3541) [`6c081ab87`](https://github.com/statelyai/xstate/commit/6c081ab87c4d344012ff72bae295de8f3ccdcca1) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with not being able to read the updated snapshot of a child when receiving and processing events from it and when using `predictableActionArguments` flag.

## 4.33.2

### Patch Changes

- [#3523](https://github.com/statelyai/xstate/pull/3523) [`129bcf927`](https://github.com/statelyai/xstate/commit/129bcf927e065d8d8a1a3425fa13b62c930a4727) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a regression that caused child actors not being correctly stopped when their parent reached a final state.

## 4.33.1

### Patch Changes

- [#3514](https://github.com/statelyai/xstate/pull/3514) [`b451f5789`](https://github.com/statelyai/xstate/commit/b451f5789fdfcfe05b9212e6754ae07ed0ee7cf3) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `.nextState(event)` calls accidentally executing actions in machines with `predictableActionArguments`.

## 4.33.0

### Minor Changes

- [#3289](https://github.com/statelyai/xstate/pull/3289) [`c0a147e25`](https://github.com/statelyai/xstate/commit/c0a147e256e9d32d2bbe4bc098839c9dee25213a) Thanks [@Andarist](https://github.com/Andarist)! - A new [`predictableActionArguments`](https://xstate.js.org/docs/guides/actions.html) feature flag has been added that allows you to opt into some fixed behaviors that will be the default in v5. With this flag:
  - XState will always call an action with the event directly responsible for the related transition,
  - you also automatically opt-into [`preserveActionOrder`](https://xstate.js.org/docs/guides/context.html#action-order).

  Please be aware that you might not able to use `state` from the `meta` argument when using this flag.

- [#3126](https://github.com/statelyai/xstate/pull/3126) [`37b751cb3`](https://github.com/statelyai/xstate/commit/37b751cb3c80073d6f559f0eba2ae3619a643e63) Thanks [@Andarist](https://github.com/Andarist)! - All `exit` actions in the machine will now be correctly resolved and executed when a machine gets stopped or reaches its top-level final state. Previously, the actions were not correctly resolved and that was leading to runtime errors.

  To implement this fix in a reliable way, a new internal event has been introduced: `{ type: 'xstate.stop' }` and when the machine stops its execution, all exit handlers of the current state (i.e. the active state nodes) will be called with that event. You should always assume that an exit handler might be called with that event.

### Patch Changes

- [#3178](https://github.com/statelyai/xstate/pull/3178) [`6badd2ba3`](https://github.com/statelyai/xstate/commit/6badd2ba3642391bee640aa4914003ad57f2e703) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added a dev-only error when `forwardTo` accidentally ends up trying to forward an event to an undefined actor. Such a situation indicates a logical error and risks an infinite loop.

- [#3453](https://github.com/statelyai/xstate/pull/3453) [`368ed9b1c`](https://github.com/statelyai/xstate/commit/368ed9b1cd0ea2df8cbf6662b352455afae7abfa) Thanks [@pixtron](https://github.com/pixtron)! - Call the `complete` callback of the subscribed `observer` when an interpreter gets stopped.

- [#3422](https://github.com/statelyai/xstate/pull/3422) [`e35493f59`](https://github.com/statelyai/xstate/commit/e35493f59d277ca57f0982417d5ba3bca0a352ed) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with parallel regions not always being correctly reentered on external transitions of the containing parallel state targeting another region within that parallel state.

- [#3447](https://github.com/statelyai/xstate/pull/3447) [`e93754d7a`](https://github.com/statelyai/xstate/commit/e93754d7a65d8c143bcb0070e8412ca4ebc9e523) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The types for `state.nextEvents` are now properly typed to the actual event types of the machine. Original PR: #1115 (Thanks @alexreardon!)

- [#3424](https://github.com/statelyai/xstate/pull/3424) [`88d540eb8`](https://github.com/statelyai/xstate/commit/88d540eb8e0b659c9621cc5c365bd626a000c1d7) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with targeted ancestors not being correctly reentered during external transitions.

## 5.0.0-alpha.0

### Major Changes

- [#1045](https://github.com/statelyai/xstate/pull/1045) [`7f3b84816`](https://github.com/statelyai/xstate/commit/7f3b84816564d951b6b29afdd7075256f1f59501) Thanks [@davidkpiano](https://github.com/davidkpiano)! - - The third argument of `machine.transition(state, event)` has been removed. The `context` should always be given as part of the `state`.
  - There is a new method: `machine.microstep(state, event)` which returns the resulting intermediate `State` object that represents a single microstep being taken when transitioning from `state` via the `event`. This is the `State` that does not take into account transient transitions nor raised events, and is useful for debugging.

  - The `state.events` property has been removed from the `State` object, and is replaced internally by `state._internalQueue`, which represents raised events to be processed in a macrostep loop. The `state._internalQueue` property should be considered internal (not used in normal development).

  - The `state.historyValue` property now more closely represents the original SCXML algorithm, and is a mapping of state node IDs to their historic descendent state nodes. This is used for resolving history states, and should be considered internal.

  - The `stateNode.isTransient` property is removed from `StateNode`.

  - The `.initial` property of a state node config object can now contain executable content (i.e., actions):

  ```js
  // ...
  initial: {
    target: 'someTarget',
    actions: [/* initial actions */]
  }
  ```

  - Assign actions (via `assign()`) will now be executed "in order", rather than automatically prioritized. They will be evaluated after previously defined actions are evaluated, and actions that read from `context` will have those intermediate values applied, rather than the final resolved value of all `assign()` actions taken, which was the previous behavior.

  This shouldn't change the behavior for most state machines. To maintain the previous behavior, ensure that `assign()` actions are defined before any other actions.

* [#1669](https://github.com/statelyai/xstate/pull/1669) [`969a2f4fc`](https://github.com/statelyai/xstate/commit/969a2f4fc0bc9147b9a52da25306e5c13b97f159) Thanks [@davidkpiano](https://github.com/davidkpiano)! - An error will be thrown if an `initial` state key is not specified for compound state nodes. For example:

  ```js
  const lightMachine = createMachine({
    id: "light",
    initial: "green",
    states: {
      green: {},
      yellow: {},
      red: {
        // Forgotten initial state:
        // initial: 'walk',
        states: {
          walk: {},
          wait: {},
        },
      },
    },
  });
  ```

  You will get the error:

  ```
  No initial state specified for state node "#light.red". Try adding { initial: "walk" } to the state config.
  ```

- [#2294](https://github.com/statelyai/xstate/pull/2294) [`c0a6dcafa`](https://github.com/statelyai/xstate/commit/c0a6dcafa1a11a5ff1660b57e0728675f155c292) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The machine's `context` is now restricted to an `object`. This was the most common usage, but now the typings prevent `context` from being anything but an object:

  ```ts
  const machine = createMachine({
    // This will produce the TS error:
    // "Type 'string' is not assignable to type 'object | undefined'"
    context: "some string",
  });
  ```

  If `context` is `undefined`, it will now default to an empty object `{}`:

  ```ts
  const machine = createMachine({
    // No context
  });

  machine.initialState.context;
  // => {}
  ```

* [#1260](https://github.com/statelyai/xstate/pull/1260) [`172d6a7e1`](https://github.com/statelyai/xstate/commit/172d6a7e1e4ab0fa73485f76c52675be8a1f3362) Thanks [@davidkpiano](https://github.com/davidkpiano)! - All generic types containing `TContext` and `TEvent` will now follow the same, consistent order:
  1. `TContext`
  2. `TEvent`
  3. ... All other generic types, including `TStateSchema,`TTypestate`, etc.

  ```diff
  -const service = interpret<SomeCtx, SomeSchema, SomeEvent>(someMachine);
  +const service = interpret<SomeCtx, SomeEvent, SomeSchema>(someMachine);
  ```

- [#1808](https://github.com/statelyai/xstate/pull/1808) [`31bc73e05`](https://github.com/statelyai/xstate/commit/31bc73e05692f29301f5bb5cb4b87b90773e0ef2) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Renamed `machine.withConfig(...)` to `machine.provide(...)`.

* [#878](https://github.com/statelyai/xstate/pull/878) [`e09efc720`](https://github.com/statelyai/xstate/commit/e09efc720f05246b692d0fdf17cf5d8ac0344ee6) Thanks [@Andarist](https://github.com/Andarist)! - Removed third parameter (context) from Machine's transition method. If you want to transition with a particular context value you should create appropriate `State` using `State.from`. So instead of this - `machine.transition('green', 'TIMER', { elapsed: 100 })`, you should do this - `machine.transition(State.from('green', { elapsed: 100 }), 'TIMER')`.

- [#1203](https://github.com/statelyai/xstate/pull/1203) [`145539c4c`](https://github.com/statelyai/xstate/commit/145539c4cfe1bde5aac247792622428e44342dd6) Thanks [@davidkpiano](https://github.com/davidkpiano)! - - The `execute` option for an interpreted service has been removed. If you don't want to execute actions, it's recommended that you don't hardcode implementation details into the base `machine` that will be interpreted, and extend the machine's `options.actions` instead. By default, the interpreter will execute all actions according to SCXML semantics (immediately upon transition).
  - Dev tools integration has been simplified, and Redux dev tools support is no longer the default. It can be included from `xstate/devTools/redux`:

  ```js
  import { interpret } from "xstate";
  import { createReduxDevTools } from "xstate/devTools/redux";

  const service = interpret(someMachine, {
    devTools: createReduxDevTools({
      // Redux Dev Tools options
    }),
  });
  ```

  By default, dev tools are attached to the global `window.__xstate__` object:

  ```js
  const service = interpret(someMachine, {
    devTools: true, // attaches via window.__xstate__.register(service)
  });
  ```

  And creating your own custom dev tools adapter is a function that takes in the `service`:

  ```js
  const myCustomDevTools = (service) => {
    console.log("Got a service!");

    service.subscribe((state) => {
      // ...
    });
  };

  const service = interpret(someMachine, {
    devTools: myCustomDevTools,
  });
  ```

  - These handlers have been removed, as they are redundant and can all be accomplished with `.onTransition(...)` and/or `.subscribe(...)`:
    - `service.onEvent()`
    - `service.onSend()`
    - `service.onChange()`

  - The `service.send(...)` method no longer returns the next state. It is a `void` function (fire-and-forget).

  - The `service.sender(...)` method has been removed as redundant. Use `service.send(...)` instead.

* [#953](https://github.com/statelyai/xstate/pull/953) [`3de36bb24`](https://github.com/statelyai/xstate/commit/3de36bb24e8f59f54d571bf587407b1b6a9856e0) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Support for getters as a transition target (instead of referencing state nodes by ID or relative key) has been removed.

  The `Machine()` and `createMachine()` factory functions no longer support passing in `context` as a third argument.

  The `context` property in the machine configuration no longer accepts a function for determining context (which was introduced in 4.7). This might change as the API becomes finalized.

  The `activities` property was removed from `State` objects, as activities are now part of `invoke` declarations.

  The state nodes will not show the machine's `version` on them - the `version` property is only available on the root machine node.

  The `machine.withContext({...})` method now permits providing partial context, instead of the entire machine context.

- [#1443](https://github.com/statelyai/xstate/pull/1443) [`9e10660ec`](https://github.com/statelyai/xstate/commit/9e10660ec2f1e89cbb09a1094edb4f6b8a273a99) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `in: ...` property for transitions is removed and replaced with guards. It is recommended to use `stateIn()` and `not(stateIn())` guard creators instead:

  ```diff
  + import { stateIn } from 'xstate/guards';

  // ...
  on: {
    SOME_EVENT: {
      target: 'somewhere',
  -   in: '#someState'
  +   cond: stateIn('#someState')
    }
  }
  // ...
  ```

* [#1456](https://github.com/statelyai/xstate/pull/1456) [`8fcbddd51`](https://github.com/statelyai/xstate/commit/8fcbddd51d66716ab1d326d934566a7664a4e175) Thanks [@davidkpiano](https://github.com/davidkpiano)! - There is now support for higher-level guards, which are guards that can compose other guards:
  - `and([guard1, guard2, /* ... */])` returns `true` if _all_ guards evaluate to truthy, otherwise `false`
  - `or([guard1, guard2, /* ... */])` returns `true` if _any_ guard evaluates to truthy, otherwise `false`
  - `not(guard1)` returns `true` if a single guard evaluates to `false`, otherwise `true`

  ```js
  import { and, or, not } from "xstate/guards";

  const someMachine = createMachine({
    // ...
    on: {
      EVENT: {
        target: "somewhere",
        guard: and([
          "stringGuard",
          or([{ type: "anotherGuard" }, not(() => false)]),
        ]),
      },
    },
  });
  ```

- [#2824](https://github.com/statelyai/xstate/pull/2824) [`515cdc9c1`](https://github.com/statelyai/xstate/commit/515cdc9c148a3a1b558120c309080e9a21e876bc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Actions and guards that follow eventless transitions will now receive the event that triggered the transition instead of a "null" event (`{ type: '' }`), which no longer exists:

  ```js
  // ...
  states: {
    a: {
      on: {
        SOME_EVENT: 'b'
      }
    },
    b: {
      always: 'c'
    },
    c: {
      entry: [(_, event) => {
        // event.type is now "SOME_EVENT", not ""
      }]
    }
  }
  // ...
  ```

* [#1240](https://github.com/statelyai/xstate/pull/1240) [`6043a1c28`](https://github.com/statelyai/xstate/commit/6043a1c28d21ff8cbabc420a6817a02a1a54fcc8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `in: '...'` transition property can now be replaced with `stateIn(...)` and `stateNotIn(...)` guards, imported from `xstate/guards`:

  ```diff
  import {
    createMachine,
  + stateIn
  } from 'xstate/guards';

  const machine = createMachine({
    // ...
    on: {
      SOME_EVENT: {
        target: 'anotherState',
  -     in: '#someState',
  +     cond: stateIn('#someState')
      }
    }
  })
  ```

  The `stateIn(...)` and `stateNotIn(...)` guards also can be used the same way as `state.matches(...)`:

  ```js
  // ...
  SOME_EVENT: {
    target: 'anotherState',
    cond: stateNotIn({ red: 'stop' })
  }
  ```

  ---

  An error will now be thrown if the `assign(...)` action is executed when the `context` is `undefined`. Previously, there was only a warning.

  ---

  The SCXML event `error.execution` will be raised if assignment in an `assign(...)` action fails.

  ---

  Error events raised by the machine will be _thrown_ if there are no error listeners registered on a service via `service.onError(...)`.

- [#2824](https://github.com/statelyai/xstate/pull/2824) [`6a6b2b869`](https://github.com/statelyai/xstate/commit/6a6b2b8691626112d1d9dbf23d0a0e80ff7130a8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Eventless transitions must now be specified in the `always: { ... }` object and not in the `on: { ... }` object:

  ```diff
  someState: {
    on: {
      // Will no longer work
  -   '': { target: 'anotherState' }
    },
  + always: { target: 'anotherState' }
  }
  ```

* [#2484](https://github.com/statelyai/xstate/pull/2484) [`0b49437b1`](https://github.com/statelyai/xstate/commit/0b49437b1be3e6d9bc61304711b83300cba88dc4) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Parameterized actions now require a `params` property:

  ```diff
  // ...
  entry: [
    {
      type: 'greet',
  -   message: 'Hello'
  +   params: { message: 'Hello' }
    }
  ]
  // ...
  ```

- [#987](https://github.com/statelyai/xstate/pull/987) [`0e24ea6d6`](https://github.com/statelyai/xstate/commit/0e24ea6d62a5c1a8b7e365f2252dc930d94997c4) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `internal` property will no longer have effect for transitions on atomic (leaf-node) state nodes. In SCXML, `internal` only applies to complex (compound and parallel) state nodes:

  > Determines whether the source state is exited in transitions whose target state is a descendant of the source state. [See 3.13 Selecting and Executing Transitions for details.](https://www.w3.org/TR/scxml/#SelectingTransitions)

  ```diff
  // ...
  green: {
    on: {
      NOTHING: {
  -     target: 'green',
  -     internal: true,
        actions: doSomething
      }
    }
  }
  ```

* [#987](https://github.com/statelyai/xstate/pull/987) [`04e89f90f`](https://github.com/statelyai/xstate/commit/04e89f90f97fe25a45b5908c45f25a513f0fd70f) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The history resolution algorithm has been refactored to closely match the SCXML algorithm, which changes the shape of `state.historyValue` to map history state node IDs to their most recently resolved target state nodes.

- [#2882](https://github.com/statelyai/xstate/pull/2882) [`0096d9f7a`](https://github.com/statelyai/xstate/commit/0096d9f7afda7546fc7b1d5fdd1546f55c32bfe4) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `state.history` property has been removed. This does not affect the machine "history" mechanism.

  Storing previous state should now be done explicitly:

  ```js
  let previousState;

  const service = interpret(someMachine)
    .onTransition((state) => {
      // previousState represents the last state here

      // ...

      // update the previous state at the end
      previousState = state;
    })
    .start();
  ```

* [#1456](https://github.com/statelyai/xstate/pull/1456) [`8fcbddd51`](https://github.com/statelyai/xstate/commit/8fcbddd51d66716ab1d326d934566a7664a4e175) Thanks [@davidkpiano](https://github.com/davidkpiano)! - BREAKING: The `cond` property in transition config objects has been renamed to `guard`. This unifies terminology for guarded transitions and guard predicates (previously called "cond", or "conditional", predicates):

  ```diff
  someState: {
    on: {
      EVENT: {
        target: 'anotherState',
  -     cond: 'isValid'
  +     guard: 'isValid'
      }
    }
  }
  ```

- [#2060](https://github.com/statelyai/xstate/pull/2060) [`b200e0e0b`](https://github.com/statelyai/xstate/commit/b200e0e0b7123797086080b75abdfcf2fce45253) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `Machine()` function has been removed. Use the `createMachine()` function instead.

  ```diff
  -import { Machine } from 'xstate';
  +import { createMachine } from 'xstate';

  -const machine = Machine({
  +const machine = createMachine({
    // ...
  });
  ```

* [#3148](https://github.com/statelyai/xstate/pull/3148) [`7a68cbb61`](https://github.com/statelyai/xstate/commit/7a68cbb615afb6556c83868535dae67af366a117) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `spawn` is no longer importable from `xstate`. Instead you get it in `assign` like this:

  ```js
  assign((ctx, ev, { spawn }) => {
    return {
      ...ctx,
      actorRef: spawn(promiseActor),
    };
  });
  ```

  In addition to that, you can now `spawn` actors defined in your implementations object, in the same way that you were already able to do that with `invoke`. To do that just reference the defined actor like this:

  ```js
  spawn("promiseActor");
  ```

- [#2869](https://github.com/statelyai/xstate/pull/2869) [`9437c3de9`](https://github.com/statelyai/xstate/commit/9437c3de912c2a38c04798cbb94f267a1e5db3f8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `service.batch(events)` method is no longer available.

* [#2191](https://github.com/statelyai/xstate/pull/2191) [`0038c7b1e`](https://github.com/statelyai/xstate/commit/0038c7b1e2050fe7262849aab8fdff4a7ce7cf92) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `StateSchema` type has been removed from all generic type signatures.

- [#3148](https://github.com/statelyai/xstate/pull/3148) [`7a68cbb61`](https://github.com/statelyai/xstate/commit/7a68cbb615afb6556c83868535dae67af366a117) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `EmittedFrom` type helper has been renamed to `SnapshotFrom`.

* [#1163](https://github.com/statelyai/xstate/pull/1163) [`390eaaa52`](https://github.com/statelyai/xstate/commit/390eaaa523cb0dd243e39c6300e671606c1e45fc) Thanks [@davidkpiano](https://github.com/davidkpiano)! - **Breaking:** The `state.children` property is now a mapping of invoked actor IDs to their `ActorRef` instances.

  **Breaking:** The way that you interface with invoked/spawned actors is now through `ActorRef` instances. An `ActorRef` is an opaque reference to an `Actor`, which should be never referenced directly.

  **Breaking:** The `origin` of an `SCXML.Event` is no longer a string, but an `ActorRef` instance.

- [#3148](https://github.com/statelyai/xstate/pull/3148) [`7a68cbb61`](https://github.com/statelyai/xstate/commit/7a68cbb615afb6556c83868535dae67af366a117) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `services` option passed as the second argument to `createMachine(config, options)` is renamed to `actors`. Each value in `actors` should be a function that takes in `context` and `event` and returns a [behavior](TODO: link) for an actor. The provided behavior creators are:
  - `fromMachine`
  - `fromPromise`
  - `fromCallback`
  - `fromObservable`
  - `fromEventObservable`

  ```diff
  import { createMachine } from 'xstate';
  +import { fromPromise } from 'xstate/actors';

  const machine = createMachine(
    {
      // ...
      invoke: {
        src: 'fetchFromAPI'
      }
    },
    {
  -   services: {
  +   actors: {
  -     fetchFromAPI: (context, event) => {
  +     fetchFromAPI: (context, event) => fromPromise(() => {
          // ... (return a promise)
        })
      }
    }
  );
  ```

* [#878](https://github.com/statelyai/xstate/pull/878) [`e09efc720`](https://github.com/statelyai/xstate/commit/e09efc720f05246b692d0fdf17cf5d8ac0344ee6) Thanks [@Andarist](https://github.com/Andarist)! - Support for compound string state values has been dropped from Machine's transition method. It's no longer allowed to call transition like this - `machine.transition('a.b', 'NEXT')`, instead it's required to use "state value" representation like this - `machine.transition({ a: 'b' }, 'NEXT')`.

- [#898](https://github.com/statelyai/xstate/pull/898) [`025a2d6a2`](https://github.com/statelyai/xstate/commit/025a2d6a295359a746bee6ffc2953ccc51a6aaad) Thanks [@davidkpiano](https://github.com/davidkpiano)! - - Breaking: activities removed (can be invoked)

  Since activities can be considered invoked services, they can be implemented as such. Activities are services that do not send any events back to the parent machine, nor do they receive any events, other than a "stop" signal when the parent changes to a state where the activity is no longer active. This is modeled the same way as a callback service is modeled.

* [#878](https://github.com/statelyai/xstate/pull/878) [`e09efc720`](https://github.com/statelyai/xstate/commit/e09efc720f05246b692d0fdf17cf5d8ac0344ee6) Thanks [@Andarist](https://github.com/Andarist)! - Removed previously deprecated config properties: `onEntry`, `onExit`, `parallel` and `forward`.

- [#2876](https://github.com/statelyai/xstate/pull/2876) [`c99bb43af`](https://github.com/statelyai/xstate/commit/c99bb43afec01ddee86fc746c346ea1aeeca687d) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Typings for `Typestate` have been removed. The reason for this is that types for typestates needed to be manually specified, which is unsound because it is possible to specify _impossible_ typestates; i.e., typings for a state's `value` and `context` that are impossible to achieve.

* [#2840](https://github.com/statelyai/xstate/pull/2840) [`fc5ca7b7f`](https://github.com/statelyai/xstate/commit/fc5ca7b7fcd2d7821ce2409743c50505529104e7) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Invoked/spawned actors are no longer available on `service.children` - they can only be accessed from `state.children`.

- [#1811](https://github.com/statelyai/xstate/pull/1811) [`5d16a7365`](https://github.com/statelyai/xstate/commit/5d16a73651e97dd0228c5215cb2452a4d9951118) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Prefix wildcard event descriptors are now supported. These are event descriptors ending with `".*"` which will match all events that start with the prefix (the partial event type before `".*"`):

  ```js
  // ...
  on: {
    'mouse.click': {/* ... */},
    // Matches events such as:
    // "pointer.move"
    // "pointer.move.out"
    // "pointer"
    'pointer.*': {/* ... */}
  }
  // ...
  ```

  Note: wildcards are only valid as the entire event type (`"*"`) or at the end of an event type, preceded by a period (`".*"`):
  - ✅ `"*"`
  - ✅ `"event.*"`
  - ✅ `"event.something.*"`
  - ❌ ~~`"event.*.something"`~~
  - ❌ ~~`"event*"`~~
  - ❌ ~~`"event*.some*thing"`~~
  - ❌ ~~`"*.something"`~~

* [#1456](https://github.com/statelyai/xstate/pull/1456) [`8fcbddd51`](https://github.com/statelyai/xstate/commit/8fcbddd51d66716ab1d326d934566a7664a4e175) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The interface for guard objects has changed. Notably, all guard parameters should be placed in the `params` property of the guard object:

  Example taken from [Custom Guards](https://xstate.js.org/docs/guides/guards.html#custom-guards):

  ```diff
  -cond: {
  +guard: {
  - name: 'searchValid', // `name` property no longer used
    type: 'searchValid',
  - minQueryLength: 3
  + params: {
  +   minQueryLength: 3
  + }
  }
  ```

- [#1054](https://github.com/statelyai/xstate/pull/1054) [`53a594e9a`](https://github.com/statelyai/xstate/commit/53a594e9a1b49ccb1121048a5784676f83950024) Thanks [@Andarist](https://github.com/Andarist)! - `Machine#transition` no longer handles invalid state values such as values containing non-existent state regions. If you rehydrate your machines and change machine's schema then you should migrate your data accordingly on your own.

* [#1002](https://github.com/statelyai/xstate/pull/1002) [`31a0d890f`](https://github.com/statelyai/xstate/commit/31a0d890f55d8f0b06772c9fd510b18302b76ebb) Thanks [@Andarist](https://github.com/Andarist)! - Removed support for `service.send(type, payload)`. We are using `send` API at multiple places and this was the only one supporting this shape of parameters. Additionally, it had not strict TS types and using it was unsafe (type-wise).

### Minor Changes

- [#3148](https://github.com/statelyai/xstate/pull/3148) [`7a68cbb61`](https://github.com/statelyai/xstate/commit/7a68cbb615afb6556c83868535dae67af366a117) Thanks [@davidkpiano](https://github.com/davidkpiano)! - `onSnapshot` is now available for invoke configs. You can specify a transition there to be taken when a snapshot of an invoked actor gets updated. It works similarly to `onDone`/`onError`.

* [#1041](https://github.com/statelyai/xstate/pull/1041) [`b24e47b9e`](https://github.com/statelyai/xstate/commit/b24e47b9e7a59a5b0527d4386cea3af16c84ca7a) Thanks [@Andarist](https://github.com/Andarist)! - Support for specifying states deep in the hierarchy has been added for the `initial` property. It's also now possible to specify multiple states as initial ones - so you can enter multiple descendants which have to be **parallel** to each other. Keep also in mind that you can only target descendant states with the `initial` property - it's not possible to target states from another regions.

  Those are now possible:

  ```js
  {
    initial: '#some_id',
    initial: ['#some_id', '#another_id'],
    initial: { target: '#some_id' },
    initial: { target: ['#some_id', '#another_id'] },
  }
  ```

- [#1028](https://github.com/statelyai/xstate/pull/1028) [`0c6cfee9a`](https://github.com/statelyai/xstate/commit/0c6cfee9a6d603aa1756e3a6d0f76d4da1486caf) Thanks [@Andarist](https://github.com/Andarist)! - Added support for expressions to `cancel` action.

* [#898](https://github.com/statelyai/xstate/pull/898) [`c9cda27cb`](https://github.com/statelyai/xstate/commit/c9cda27cbe52b9c706ccb63b709d22d049be31e3) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Added interop observable symbols to `ActorRef` so that actor refs are compatible with libraries like RxJS.

## 4.32.1

### Patch Changes

- [#3292](https://github.com/statelyai/xstate/pull/3292) [`16514e466`](https://github.com/statelyai/xstate/commit/16514e4663deba95731a84deaee94c17edec1e06) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue in the `EmittedFrom` type helper that could prevent it from inferring the desired type from some services.

## 4.32.0

### Minor Changes

- [#3234](https://github.com/statelyai/xstate/pull/3234) [`ce376b388`](https://github.com/statelyai/xstate/commit/ce376b3889ea900e67d20026517b87185377c32e) Thanks [@Andarist](https://github.com/Andarist)! - Added a `StateValueFrom` helper that can be used to extract valid state values from a machine. This might specifically be useful with typegen because typegenless `state.matches` accepts `any` anyway.

### Patch Changes

- [#3215](https://github.com/statelyai/xstate/pull/3215) [`44c66e74f`](https://github.com/statelyai/xstate/commit/44c66e74f9eafbb326979234e2bbe51e38dc3a86) Thanks [@tom-sherman](https://github.com/tom-sherman)! - Removing the timeout that's built in to `waitFor` is now supported by explicitly passing an `Infinity` value.

  Example usage:

  ```js
  import { waitFor } from "xstate/lib/waitFor";

  // This will
  const loggedInState = await waitFor(
    loginService,
    (state) => state.hasTag("loggedIn"),
    { timeout: Infinity },
  );
  ```

  This fixes a bug that causes `waitFor` to reject with an error immediately due to the behaviour of `setTimeout`.

- [#3230](https://github.com/statelyai/xstate/pull/3230) [`780458c92`](https://github.com/statelyai/xstate/commit/780458c921d4525c7a00119c7eb43d4833978861) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with typegen types not being able to provide events that had a union of strings as their `type` (such as `{ type: 'INC' | 'DEC'; value: number; }`).

- [#3252](https://github.com/statelyai/xstate/pull/3252) [`a94dfd467`](https://github.com/statelyai/xstate/commit/a94dfd46772cacc59154c165f27122164f48625b) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `EventFrom` not being able to extract events that had a union of strings as their `type` (such as `{ type: 'INC' | 'DEC'; value: number; }`).

- [#3090](https://github.com/statelyai/xstate/pull/3090) [`c4f73ca13`](https://github.com/statelyai/xstate/commit/c4f73ca1356d106423c8b4ee34865f7e4f2d2bb6) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with action objects not receiving correct event types when used in the second argument to the `createMachine`.

- [#3238](https://github.com/statelyai/xstate/pull/3238) [`3df6335ef`](https://github.com/statelyai/xstate/commit/3df6335ef8db4edcf0a47d4c559716552ce4bbe8) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The typings for `sendTo(...)` have been fixed.

- [#3228](https://github.com/statelyai/xstate/pull/3228) [`fe5f0e6c9`](https://github.com/statelyai/xstate/commit/fe5f0e6c9bbb6ff740673889892301c8989eacfd) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with inline functions in the config object used as transition actions not having their argument types inferred.

- [#3252](https://github.com/statelyai/xstate/pull/3252) [`a94dfd467`](https://github.com/statelyai/xstate/commit/a94dfd46772cacc59154c165f27122164f48625b) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with default `TEvent` (`{ type: string }`) not being correctly provided to inline transition actions.

## 4.31.0

### Minor Changes

- [#3190](https://github.com/statelyai/xstate/pull/3190) [`fbf5ca0ad`](https://github.com/statelyai/xstate/commit/fbf5ca0adcafacbf170f5522eec64ac612bdeb47) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `waitFor(...)` helper function, which asynchronously _waits_ for an actor's emitted value to satisfy a `predicate` before a `timeout`, is now available.

  Example usage:

  ```js
  import { waitFor } from "xstate/lib/waitFor";

  // ...
  const loginService = interpret(loginMachine).start();

  const loggedInState = await waitFor(loginService, (state) =>
    state.hasTag("loggedIn"),
  );

  loggedInState.hasTag("loggedIn"); // true
  ```

- [#3200](https://github.com/statelyai/xstate/pull/3200) [`56c0a36`](https://github.com/statelyai/xstate/commit/56c0a36f222195d0b18edd7a72d5429a213b3808) Thanks [@Andarist](https://github.com/Andarist)! - Subscribing to a stopped interpreter will now always immediately emit its state and call a completion callback.

### Patch Changes

- [#3166](https://github.com/statelyai/xstate/pull/3166) [`be4c5c74d`](https://github.com/statelyai/xstate/commit/be4c5c74d400a1ca58befd306029c3ce77793e3e) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `state.tags` not having correct values when resolving micro transitions (taken in response to raised events). This was creating issues when checking tags in guards.

- [#3171](https://github.com/statelyai/xstate/pull/3171) [`14f8b4785`](https://github.com/statelyai/xstate/commit/14f8b4785599fb366ae2901c03c2a3202594499c) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `onDone` on parallel states not being "called" correctly when a parallel state had a history state defined directly on it.

- [#2939](https://github.com/statelyai/xstate/pull/2939) [`360e85462`](https://github.com/statelyai/xstate/commit/360e8546298c4a06b6d51d8f12c0563672dd7acf) Thanks [@Andarist](https://github.com/Andarist)! - Fixed issues with not disposing some cached internal values when stopping interpreters, which could have led to issues when starting such an interpreter again.

- [#3153](https://github.com/statelyai/xstate/pull/3153) [`b36ef9dda`](https://github.com/statelyai/xstate/commit/b36ef9dda560fca4c00428f48742fd9d2e325324) Thanks [@Andarist](https://github.com/Andarist)! - Made type displays (like in the IDE tooltips etc) more readable by using a type interface for the internal `ResolveTypegenMeta` type.

## 4.30.6

### Patch Changes

- [#3131](https://github.com/statelyai/xstate/pull/3131) [`d9a0bcfc9`](https://github.com/statelyai/xstate/commit/d9a0bcfc9be03e49726d6dc4a6bbce25239913a1) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with event type being inferred from too many places within `createMachine` call and possibly ending up as `any`/`AnyEventObject` for the entire machine.

- [#3133](https://github.com/statelyai/xstate/pull/3133) [`4feef9d47`](https://github.com/statelyai/xstate/commit/4feef9d47f81d1b28f2f898431eb4bd1c42d8368) Thanks [@fw6](https://github.com/fw6)! - Fixed compatibility with esoteric [Mini Program](https://developers.weixin.qq.com/miniprogram/en/dev/framework/app-service/) environment where `global` object was available but `global.console` wasn't.

- [#3140](https://github.com/statelyai/xstate/pull/3140) [`502ffe91a`](https://github.com/statelyai/xstate/commit/502ffe91a19579f5f747b76ce29d50de81e8b15c) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with interpreters started using a persisted state not being "resolved" in full. This could cause some things, such as `after` transitions, not being executed correctly after starting an interpreter like this.

- [#3147](https://github.com/statelyai/xstate/pull/3147) [`155539c85`](https://github.com/statelyai/xstate/commit/155539c8597b2f2783e8419c782922545d7e6424) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a TS inference issue causing some functions to infer the constraint type for the event type even though a `StateMachine` passed to the function was parametrized with a concrete type for the event. More information can be found [here](https://github.com/statelyai/xstate/issues/3141#issuecomment-1063995705).

- [#3146](https://github.com/statelyai/xstate/pull/3146) [`4cf89b5f9`](https://github.com/statelyai/xstate/commit/4cf89b5f9cf645f741164d23e3bc35dd7c5706f6) Thanks [@Andarist](https://github.com/Andarist)! - Fixed compatibility of `Interpreter` with older versions of TypeScript. This ensures that our interpreters can correctly be consumed by functions expecting `ActorRef` interface (like for example `useSelector`).

- [#3139](https://github.com/statelyai/xstate/pull/3139) [`7b45fda9e`](https://github.com/statelyai/xstate/commit/7b45fda9e1bd544b505c86ddcd6cf1f949007fef) Thanks [@Andarist](https://github.com/Andarist)! - `InterpreterFrom` and `ActorRefFrom` types used on machines with typegen data should now correctly return types with final/resolved typegen data. The "final" type here means a type that already encodes the information that all required implementations have been provided. Before this change this wouldn't typecheck correctly:

  ```ts
  const machine = createMachine({
    // this encodes that we still expect `myAction` to be provided
    tsTypes: {} as Typegen0,
  });
  const service: InterpreterFrom<typeof machine> = machine.withConfig({
    actions: {
      myAction: () => {},
    },
  });
  ```

- [#3097](https://github.com/statelyai/xstate/pull/3097) [`c881c8ca9`](https://github.com/statelyai/xstate/commit/c881c8ca9baaf4928064a04d7034cd775a702bc2) Thanks [@davidkpiano](https://github.com/davidkpiano)! - State that is persisted and restored from `machine.resolveState(state)` will now have the correct `state.machine` value, so that `state.can(...)` and other methods will work as expected. See [#3096](https://github.com/statelyai/xstate/issues/3096) for more details.

## 4.30.5

### Patch Changes

- [#3118](https://github.com/statelyai/xstate/pull/3118) [`28e353081`](https://github.com/statelyai/xstate/commit/28e3530818e1d800eba7b6d821bde0c0048f0579) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a bundling issue that prevented the `keys()` export to be preserved in the previous release.

## 4.30.4

### Patch Changes

- [#3104](https://github.com/statelyai/xstate/pull/3104) [`3706c62f4`](https://github.com/statelyai/xstate/commit/3706c62f49daa5cf84172713a004eb26704342f5) Thanks [@Andarist](https://github.com/Andarist)! - Fixed `ContextFrom` helper type to work on typegened machines.

- [#3113](https://github.com/statelyai/xstate/pull/3113) [`144131bed`](https://github.com/statelyai/xstate/commit/144131beda5c00a15fbe0f58a3309eac81d940eb) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `keys()` utility function export, which was removed in [#3089](https://github.com/statelyai/xstate/issues/3089), is now added back, as older versions of XState libraries may depend on it still. See [#3106](https://github.com/statelyai/xstate/issues/3106) for more details.

- [#3104](https://github.com/statelyai/xstate/pull/3104) [`3706c62f4`](https://github.com/statelyai/xstate/commit/3706c62f49daa5cf84172713a004eb26704342f5) Thanks [@Andarist](https://github.com/Andarist)! - Fixed `EventFrom` helper type to work on machines.

## 4.30.3

### Patch Changes

- [#3088](https://github.com/statelyai/xstate/pull/3088) [`9f02271a3`](https://github.com/statelyai/xstate/commit/9f02271a3dd0b314a270f54d4de56af8daab31d1) Thanks [@Andarist](https://github.com/Andarist)! - Added some internal `@ts-ignore` comments to fix consuming projects that do not use `skipLibCheck`.

- [#3082](https://github.com/statelyai/xstate/pull/3082) [`8d3f2cfea`](https://github.com/statelyai/xstate/commit/8d3f2cfea7b57b6293fd862844400353e2a7451a) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with context type being inferred from too many places within `createMachine` call and possibly ending up as `any` for the entire machine.

- [#3027](https://github.com/statelyai/xstate/pull/3027) [`97ad964bd`](https://github.com/statelyai/xstate/commit/97ad964bd064ce48c28323052557336ed4def1a9) Thanks [@hedgepigdaniel](https://github.com/hedgepigdaniel)! - Fixed an issue with not being able to call `createMachine` in a generic context when the type for the context was generic and not concrete.

- [#3084](https://github.com/statelyai/xstate/pull/3084) [`50c271dc1`](https://github.com/statelyai/xstate/commit/50c271dc1a1a05b035364f8247aa4d80d613864f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with context type defined using `schema.context` being sometimes widened based on `config.context`. If both are given the `schema.context` should always take precedence and should represent the complete type of the context.

- [#3089](https://github.com/statelyai/xstate/pull/3089) [`862697e29`](https://github.com/statelyai/xstate/commit/862697e2990934d46050580d7e09c749d09d8426) Thanks [@Andarist](https://github.com/Andarist)! - Fixed compatibility with Skypack by exporting some shared utilities from root entry of XState and consuming them directly in other packages (this avoids accessing those things using deep imports and thus it avoids creating those compatibility problems).

- [#3087](https://github.com/statelyai/xstate/pull/3087) [`ae9579497`](https://github.com/statelyai/xstate/commit/ae95794971f765e3f984f4080f8a92236c53cd6c) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `ActorRefFrom` not resolving the typegen metadata from machine types given to it. This could sometimes result in types assignability problems, especially when using machine factories and `spawn`.

## 4.30.2

### Patch Changes

- [#3063](https://github.com/statelyai/xstate/pull/3063) [`c826559b4`](https://github.com/statelyai/xstate/commit/c826559b4c495f64c85dd79f1d1262ae9e7d15bf) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a type compatibility with Svelte's readables. It should be possible again to use XState interpreters directly as readables at the type-level.

- [#3051](https://github.com/statelyai/xstate/pull/3051) [`04091f29c`](https://github.com/statelyai/xstate/commit/04091f29cb80dd8e6c95e42668bd56f02f775973) Thanks [@Andarist](https://github.com/Andarist)! - Fixed type compatibility with functions accepting machines that were created before typegen was a thing in XState. This should make it possible to use the latest version of XState with `@xstate/vue`, `@xstate/react@^1` and some community packages.

  Note that this change doesn't make those functions to accept machines that have typegen information on them. For that the signatures of those functions would have to be adjusted.

- [#3077](https://github.com/statelyai/xstate/pull/3077) [`2c76ecac5`](https://github.com/statelyai/xstate/commit/2c76ecac5de73fbb3a2376a0f66802480ec9549f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with nested `state.matches` calls when the typegen was involved. The `state` ended up being `never` and thus not usable.

## 4.30.1

### Patch Changes

- [#3040](https://github.com/statelyai/xstate/pull/3040) [`18dc2b3e2`](https://github.com/statelyai/xstate/commit/18dc2b3e2c49527b2155063490bb7295f1f06043) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The `AnyState` and `AnyStateMachine` types are now available, which can be used to express any state and state machine, respectively:

  ```ts
  import type { AnyState, AnyStateMachine } from "xstate";

  // A function that takes in any state machine
  function visualizeMachine(machine: AnyStateMachine) {
    // (exercise left to reader)
  }

  function logState(state: AnyState) {
    // ...
  }
  ```

- [#3042](https://github.com/statelyai/xstate/pull/3042) [`e53396f08`](https://github.com/statelyai/xstate/commit/e53396f083091db26c117000ce6ec070914360e9) Thanks [@suerta-git](https://github.com/suerta-git)! - Added the `AnyStateConfig` type, which represents any `StateConfig<...>`:

  ```ts
  import type { AnyStateConfig } from "xstate";
  import { State } from "xstate";

  // Retrieving the state config from localStorage
  const stateConfig: AnyStateConfig = JSON.parse(
    localStorage.getItem("app-state"),
  );

  // Use State.create() to restore state from config object with correct type
  const previousState = State.create(stateConfig);
  ```

## 4.30.0

### Minor Changes

- [#2965](https://github.com/statelyai/xstate/pull/2965) [`8b8f719c3`](https://github.com/statelyai/xstate/commit/8b8f719c36ab2c09fcd11b529cc6c9c89a06ad2e) Thanks [@satyasinha](https://github.com/satyasinha)! - All actions are now available in the `actions` variable when importing: `import { actions } from 'xstate'`

- [#2892](https://github.com/statelyai/xstate/pull/2892) [`02de3d44f`](https://github.com/statelyai/xstate/commit/02de3d44f8ca87b4dcb4153d3560da7d43ee9d0b) Thanks [@davidkpiano](https://github.com/davidkpiano)! - Persisted state can now be easily restored to a state compatible with the machine without converting it to a `State` instance first:

  ```js
  // Persisting a state
  someService.subscribe((state) => {
    localStorage.setItem("some-state", JSON.stringify(state));
  });

  // Restoring a state
  const stateJson = localStorage.getItem("some-state");

  // No need to convert `stateJson` object to a state!
  const someService = interpret(someMachine).start(stateJson);
  ```

### Patch Changes

- [#3012](https://github.com/statelyai/xstate/pull/3012) [`ab431dcb8`](https://github.com/statelyai/xstate/commit/ab431dcb8bd67a3f0bcfc9b6ca31779bb15d14af) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with a reference to `@types/node` being inserted into XState's compiled output. This could cause unexpected issues in projects expecting APIs like `setTimeout` to be typed with browser compatibility in mind.

- [#3023](https://github.com/statelyai/xstate/pull/3023) [`642e9f5b8`](https://github.com/statelyai/xstate/commit/642e9f5b83dae79f016be8b657d25499077bbcda) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with states created using `machine.getInitialState` not being "resolved" in full. This could cause some things, such as `after` transitions, not being executed correctly after starting an interpreter using such state.

- [#2982](https://github.com/statelyai/xstate/pull/2982) [`a39145580`](https://github.com/statelyai/xstate/commit/a391455803171dcf03a1a0ec589f9dd603260d63) Thanks [@Andarist](https://github.com/Andarist)! - Marked all phantom properties on the `StateMachine` type as deprecated. This deprioritized them in IDEs so they don't popup as first suggestions during property access.

- [#2992](https://github.com/statelyai/xstate/pull/2992) [`22737adf2`](https://github.com/statelyai/xstate/commit/22737adf211971197f3809f406ac3bee54dc69f0) Thanks [@Andarist](https://github.com/Andarist), [@mattpocock](https://github.com/mattpocock)! - Fixed an issue with `state.context` becoming `any` after `state.matches` when typegen is used.

- [#2981](https://github.com/statelyai/xstate/pull/2981) [`edf60d67b`](https://github.com/statelyai/xstate/commit/edf60d67b3ca58eca96c7853410528c4e4abac7b) Thanks [@Andarist](https://github.com/Andarist)! - Moved an internal `@ts-ignore` to a JSDoc-style comment to fix consuming projects that do not use `skipLibCheck`. Regular inline and block comments are not preserved in the TypeScript's emit.

## 4.29.0

### Minor Changes

- [#2674](https://github.com/statelyai/xstate/pull/2674) [`1cd26811c`](https://github.com/statelyai/xstate/commit/1cd26811cea441366a082b0f77c7a6ffb135dc38) Thanks [@Andarist](https://github.com/Andarist)! - Using `config.schema` becomes the preferred way of "declaring" TypeScript generics with this release:

  ```js
  createMachine({
      schema: {
          context: {} as { count: number },
          events: {} as { type: 'INC' } | { type: 'DEC' }
      }
  })
  ```

  This allows us to leverage the inference algorithm better and unlocks some exciting possibilities for using XState in a more type-strict manner.

- [#2674](https://github.com/statelyai/xstate/pull/2674) [`1cd26811c`](https://github.com/statelyai/xstate/commit/1cd26811cea441366a082b0f77c7a6ffb135dc38) Thanks [@Andarist](https://github.com/Andarist), [@mattpocock](https://github.com/mattpocock)! - Added the ability to tighten TS declarations of machine with generated metadata. This opens several exciting doors to being able to use typegen seamlessly with XState to provide an amazing typing experience.

  With the [VS Code extension](https://marketplace.visualstudio.com/items?itemName=statelyai.stately-vscode), you can specify a new attribute called `tsTypes: {}` in your machine definition:

  ```ts
  const machine = createMachine({
    tsTypes: {},
  });
  ```

  The extension will automatically add a type assertion to this property, which allows for type-safe access to a lot of XState's API's.

  ⚠️ This feature is in beta. Actions/services/guards/delays might currently get incorrectly annotated if they are called "in response" to always transitions or raised events. We are working on fixing this, both in XState and in the typegen.

### Patch Changes

- [#2962](https://github.com/statelyai/xstate/pull/2962) [`32520650b`](https://github.com/statelyai/xstate/commit/32520650b7d6b43e416b896054033432aaede5d5) Thanks [@mattpocock](https://github.com/mattpocock)! - Added `t()`, which can be used to provide types for `schema` attributes in machine configs:

  ```ts
  import { t, createMachine } from "xstate";

  const machine = createMachine({
    schema: {
      context: t<{ value: number }>(),
      events: t<{ type: "EVENT_1" } | { type: "EVENT_2" }>(),
    },
  });
  ```

- [#2957](https://github.com/statelyai/xstate/pull/2957) [`8550ddda7`](https://github.com/statelyai/xstate/commit/8550ddda73e2ad291e19173d7fa8d13e3336fbb9) Thanks [@davidkpiano](https://github.com/davidkpiano)! - The repository links have been updated from `github.com/davidkpiano` to `github.com/statelyai`.

## 4.28.1

### Patch Changes

- [#2943](https://github.com/statelyai/xstate/pull/2943) [`e9f3f07a1`](https://github.com/statelyai/xstate/commit/e9f3f07a1ee9fe97af7e8f532c5b3dd3c4f73cec) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an infinite loop when initially spawned actor (in an initial context) responded synchronously to its parent.

- [#2953](https://github.com/statelyai/xstate/pull/2953) [`90fa97008`](https://github.com/statelyai/xstate/commit/90fa97008970283f17a3f2f6aa9b1b7071593e80) Thanks [@Andarist](https://github.com/Andarist)! - Bring back the global type declaration for the `Symbol.observable` to fix consuming projects that do not use `skipLibCheck`.

- [#2903](https://github.com/statelyai/xstate/pull/2903) [`b6dde9075`](https://github.com/statelyai/xstate/commit/b6dde9075adb3bb3522b4b8f8eeb804d3221a527) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with exit actions being called in random order when stopping a machine. They should always be called in the reversed document order (the ones defined on children should be called before the ones defined on ancestors and the ones defined on states appearing later in the code should be called before the ones defined on their sibling states).

## 4.28.0

### Minor Changes

- [#2835](https://github.com/statelyai/xstate/pull/2835) [`029f7b75a`](https://github.com/statelyai/xstate/commit/029f7b75a22a8186e5e3983dfd980c52369ef09f) Thanks [@woutermont](https://github.com/woutermont)! - Added interop observable symbols to `ActorRef` so that actor refs are compatible with libraries like RxJS.

### Patch Changes

- [#2864](https://github.com/statelyai/xstate/pull/2864) [`4252ee212`](https://github.com/statelyai/xstate/commit/4252ee212e59fd074707b933c101662d47938849) Thanks [@davidkpiano](https://github.com/statelyai)! - Generated IDs for invocations that do not provide an `id` are now based on the state ID to avoid collisions:

  ```js
  createMachine({
    id: "test",
    initial: "p",
    states: {
      p: {
        type: "parallel",
        states: {
          // Before this change, both invoke IDs would be 'someSource',
          // which is incorrect.
          a: {
            invoke: {
              src: "someSource",
              // generated invoke ID: 'test.p.a:invocation[0]'
            },
          },
          b: {
            invoke: {
              src: "someSource",
              // generated invoke ID: 'test.p.b:invocation[0]'
            },
          },
        },
      },
    },
  });
  ```

- [#2925](https://github.com/statelyai/xstate/pull/2925) [`239b4666a`](https://github.com/statelyai/xstate/commit/239b4666ac302d80c028fef47c6e8ab7e0ae2757) Thanks [@devanfarrell](https://github.com/devanfarrell)! - The `sendTo(actorRef, event)` action creator introduced in `4.27.0`, which was not accessible from the package exports, can now be used just like other actions:

  ```js
  import { actions } from "xstate";

  const { sendTo } = actions;
  ```

## 4.27.0

### Minor Changes

- [#2800](https://github.com/statelyai/xstate/pull/2800) [`759a90155`](https://github.com/statelyai/xstate/commit/759a9015512bbf532d7044afe6a889c04dc7edf6) Thanks [@davidkpiano](https://github.com/statelyai)! - The `sendTo(actorRef, event)` action creator has been introduced. It allows you to specify the recipient actor ref of an event first, so that the event can be strongly typed against the events allowed to be received by the actor ref:

  ```ts
  // ...
  entry: sendTo(
    (ctx) => ctx.someActorRef,
    { type: 'EVENT_FOR_ACTOR' }
  ),
  // ...
  ```

### Patch Changes

- [#2804](https://github.com/statelyai/xstate/pull/2804) [`f3caecf5a`](https://github.com/statelyai/xstate/commit/f3caecf5ad384cfe2a843c26333aaa46a77ece68) Thanks [@davidkpiano](https://github.com/statelyai)! - The `state.can(...)` method no longer unnecessarily executes `assign()` actions and instead determines if a given event will change the state by reading transition data before evaluating actions.

- [#2856](https://github.com/statelyai/xstate/pull/2856) [`49c2e9094`](https://github.com/statelyai/xstate/commit/49c2e90945d369e2dfb2e4fc376b3f46714dce09) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with stopped children sometimes starting their own child actors. This could happen when the child was stopped synchronously (for example by its parent) when transitioning to an invoking state.

- [#2895](https://github.com/statelyai/xstate/pull/2895) [`df5ffce14`](https://github.com/statelyai/xstate/commit/df5ffce14908d0aa8056a56001039dfd260be1a4) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with some exit handlers being executed more than once when stopping a machine.

## 4.26.1

### Patch Changes

- [#2819](https://github.com/statelyai/xstate/pull/2819) [`0d51d33cd`](https://github.com/statelyai/xstate/commit/0d51d33cd6dc6ab876a5554788300282d03fa5d1) Thanks [@simonihmig](https://github.com/simonihmig)! - Support `globalThis` in `getGlobal()` for better compatibility

- [#2828](https://github.com/statelyai/xstate/pull/2828) [`c0ef3e8`](https://github.com/statelyai/xstate/commit/c0ef3e882c688e6beefb196a3293ec71b65625e3) Thanks [@davidkpiano](https://github.com/statelyai)! - XState is now compatible with TypeScript version 4.5.

## 4.26.0

### Minor Changes

- [#2672](https://github.com/statelyai/xstate/pull/2672) [`8e1d05d`](https://github.com/statelyai/xstate/commit/8e1d05dcafab0d1c8a63b07694b3f208850b0b4b) Thanks [@davidkpiano](https://github.com/statelyai)! - The `description` property is a new top-level property for state nodes and transitions, that lets you provide text descriptions:

  ```ts
  const machine = createMachine({
    // ...
    states: {
      active: {
        // ...
        description: "The task is in progress",
        on: {
          DEACTIVATE: {
            // ...
            description: "Deactivates the task",
          },
        },
      },
    },
  });
  ```

  Future Stately tooling will use the `description` to render automatically generated documentation, type hints, and enhancements to visual tools.

- [#2743](https://github.com/statelyai/xstate/pull/2743) [`e268bf34a`](https://github.com/statelyai/xstate/commit/e268bf34a0dfe442ef7b43ecf8ab5c8d81ac69fb) Thanks [@janovekj](https://github.com/janovekj)! - Add optional type parameter to narrow type returned by `EventFrom`. You can use it like this:

  ```ts
  type UpdateNameEvent = EventFrom<typeof userModel>;
  ```

### Patch Changes

- [#2738](https://github.com/statelyai/xstate/pull/2738) [`942fd90e0`](https://github.com/statelyai/xstate/commit/942fd90e0c7a942564dd9c2ffebb93d6c86698df) Thanks [@michelsciortino](https://github.com/michelsciortino)! - The `tags` property was missing from state's definitions. This is used when converting a state to a JSON string. Since this is how we serialize states within [`@xstate/inspect`](https://github.com/statelyai/xstate/tree/main/packages/xstate-inspect) this has caused inspected machines to miss the `tags` information.

- [#2740](https://github.com/statelyai/xstate/pull/2740) [`707cb981f`](https://github.com/statelyai/xstate/commit/707cb981fdb8a5c75cacb7e9bfa5c7e5a1cc1c88) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with tags being missed on a service state after starting that service using a state value, like this:

  ```js
  const service = interpret(machine).start("active");
  service.state.hasTag("foo"); // this should now return a correct result
  ```

- [#2691](https://github.com/statelyai/xstate/pull/2691) [`a72806035`](https://github.com/statelyai/xstate/commit/a728060353c9cb9bdb0cd37aacf793498a8750c8) Thanks [@davidkpiano](https://github.com/statelyai)! - Meta data can now be specified for `invoke` configs in the `invoke.meta` property:

  ```js
  const machine = createMachine({
    // ...
    invoke: {
      src: (ctx, e) => findUser(ctx.userId),
      meta: {
        summary: "Finds user",
        updatedAt: "2021-09-...",
        version: "4.12.2",
        // other descriptive meta properties
      },
    },
  });
  ```

## 4.25.0

### Minor Changes

- [#2657](https://github.com/statelyai/xstate/pull/2657) [`72155c1b7`](https://github.com/statelyai/xstate/commit/72155c1b7887b94f2d8f7cb73a1af17a591cc74c) Thanks [@mattpocock](https://github.com/mattpocock)! - Removed the ability to pass a model as a generic to `createMachine`, in favour of `model.createMachine`. This lets us cut an overload from the definition of `createMachine`, meaning errors become more targeted and less cryptic.

  This means that this approach is no longer supported:

  ```ts
  const model = createModel({});

  const machine = createMachine<typeof model>();
  ```

  If you're using this approach, you should use `model.createMachine` instead:

  ```ts
  const model = createModel({});

  const machine = model.createMachine();
  ```

### Patch Changes

- [#2659](https://github.com/statelyai/xstate/pull/2659) [`7bfeb930d`](https://github.com/statelyai/xstate/commit/7bfeb930d65eb4443c300a2d28aeef3664fcafea) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a regression in the inline actions type inference in models without explicit action creators.

  ```js
  const model = createModel(
    { foo: 100 },
    {
      events: {
        BAR: () => ({}),
      },
    },
  );

  model.createMachine({
    // `ctx` was of type `any`
    entry: (ctx) => {},
    exit: assign({
      // `ctx` was of type `unknown`
      foo: (ctx) => 42,
    }),
  });
  ```

## 4.24.1

### Patch Changes

- [#2649](https://github.com/statelyai/xstate/pull/2649) [`ad611007a`](https://github.com/statelyai/xstate/commit/ad611007a9111e8aefe9d22049ac99072588db9f) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with functions used as inline actions not always receiving the correct arguments when used with `preserveActionOrder`.

## 4.24.0

### Minor Changes

- [#2546](https://github.com/statelyai/xstate/pull/2546) [`a4cfce18c`](https://github.com/statelyai/xstate/commit/a4cfce18c0c179faef15adf25a75b08903064e28) Thanks [@davidkpiano](https://github.com/statelyai)! - You can now know if an event will cause a state change by using the new `state.can(event)` method, which will return `true` if an interpreted machine will "change" the state when sent the `event`, or `false` otherwise:

  ```js
  const machine = createMachine({
    initial: "inactive",
    states: {
      inactive: {
        on: {
          TOGGLE: "active",
        },
      },
      active: {
        on: {
          DO_SOMETHING: { actions: ["something"] },
        },
      },
    },
  });

  const state = machine.initialState;

  state.can("TOGGLE"); // true
  state.can("DO_SOMETHING"); // false

  // Also takes in full event objects:
  state.can({
    type: "DO_SOMETHING",
    data: 42,
  }); // false
  ```

  A state is considered "changed" if any of the following are true:
  - its `state.value` changes
  - there are new `state.actions` to be executed
  - its `state.context` changes

  See [`state.changed` (documentation)](https://xstate.js.org/docs/guides/states.html#state-changed) for more details.

### Patch Changes

- [#2632](https://github.com/statelyai/xstate/pull/2632) [`f8cf5dfe0`](https://github.com/statelyai/xstate/commit/f8cf5dfe0bf20c8545208ed7b1ade619933004f9) Thanks [@davidkpiano](https://github.com/statelyai)! - A regression was fixed where actions were being typed as `never` if events were specified in `createModel(...)` but not actions:

  ```ts
  const model = createModel(
    {},
    {
      events: {},
    },
  );

  model.createMachine({
    // These actions will cause TS to not compile
    entry: "someAction",
    exit: { type: "someObjectAction" },
  });
  ```

## 4.23.4

### Patch Changes

- [#2606](https://github.com/statelyai/xstate/pull/2606) [`01e5d7984`](https://github.com/statelyai/xstate/commit/01e5d7984a5441a6980eacdb06d42c2a9398bdff) Thanks [@davidkpiano](https://github.com/statelyai)! - The following utility types were previously returning `never` in some unexpected cases, and are now working as expected:
  - `ContextFrom<T>`
  - `EventFrom<T>`
  - `EmittedFrom<T>`

## 4.23.3

### Patch Changes

- [#2587](https://github.com/statelyai/xstate/pull/2587) [`5aaa8445c`](https://github.com/statelyai/xstate/commit/5aaa8445c0041c6e9c47285c18e8b71cb2d805a7) Thanks [@Andarist](https://github.com/Andarist)! - Allow for guards to be always resolved from the implementations object. This allows a guard implementation to be updated in the running service by `@xstate/react`.

## 4.23.2

### Patch Changes

- [`6c3f15c9`](https://github.com/statelyai/xstate/commit/6c3f15c967c816d5d9d235466e1cb1d030deb4a8) [#2551](https://github.com/statelyai/xstate/pull/2551) Thanks [@mattpocock](https://github.com/mattpocock)! - Widened the \*From utility types to allow extracting from factory functions.

  This allows for:

  ```ts
  const makeMachine = () => createMachine({});

  type Interpreter = InterpreterFrom<typeof makeMachine>;
  type Actor = ActorRefFrom<typeof makeMachine>;
  type Context = ContextFrom<typeof makeMachine>;
  type Event = EventsFrom<typeof makeMachine>;
  ```

  This also works for models, behaviours, and other actor types.

  The previous method for doing this was a good bit more verbose:

  ```ts
  const makeMachine = () => createMachine({});

  type Interpreter = InterpreterFrom<ReturnType<typeof machine>>;
  ```

- [`413a4578`](https://github.com/statelyai/xstate/commit/413a4578cded21beffff822d1485a3725457b768) [#2491](https://github.com/statelyai/xstate/pull/2491) Thanks [@davidkpiano](https://github.com/statelyai)! - The custom `.toString()` method on action objects is now removed which improves performance in larger applications (see [#2488](https://github.com/statelyai/xstate/discussions/2488) for more context).

- [`5e1223cd`](https://github.com/statelyai/xstate/commit/5e1223cd58485045b192677753946df2c00eddf7) [#2422](https://github.com/statelyai/xstate/pull/2422) Thanks [@davidkpiano](https://github.com/statelyai)! - The `context` property has been removed from `StateNodeConfig`, as it has never been allowed, nor has it ever done anything. The previous typing was unsafe and allowed `context` to be specified on nested state nodes:

  ```ts
  createMachine({
    context: {/* ... */}, // ✅ This is allowed
    initial: "inner",
    states: {
      inner: {
        context: {/* ... */}, // ❌ This will no longer compile
      },
    },
  });
  ```

- [`5b70c2ff`](https://github.com/statelyai/xstate/commit/5b70c2ff21cc5d8c6cf1c13b6eb7bb12611a9835) [#2508](https://github.com/statelyai/xstate/pull/2508) Thanks [@davidkpiano](https://github.com/statelyai)! - A race condition occurred when a child service is immediately stopped and the parent service tried to remove it from its undefined state (during its own initialization). This has been fixed, and the race condition no longer occurs. See [this issue](https://github.com/statelyai/xstate/issues/2507) for details.

- [`5a9500d1`](https://github.com/statelyai/xstate/commit/5a9500d1cde9bf2300a85bc81529da83f2d08361) [#2522](https://github.com/statelyai/xstate/pull/2522) Thanks [@farskid](https://github.com/farskid), [@Andarist](https://github.com/Andarist)! - Adjusted TS type definitions of the `withContext` and `withConfig` methods so that they accept "lazy context" now.

  Example:

  ```js
  const copy = machine.withContext(() => ({
    ref: spawn(() => {}),
  }));
  ```

- [`84f9fcae`](https://github.com/statelyai/xstate/commit/84f9fcae7d2b7f99800cc3bf18097ed45c48f0f5) [#2540](https://github.com/statelyai/xstate/pull/2540) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `state.hasTag('someTag')` crashing when the `state` was rehydrated.

- [`c17dd376`](https://github.com/statelyai/xstate/commit/c17dd37621a2ba46967926d550c70a35bba7024c) [#2496](https://github.com/statelyai/xstate/pull/2496) Thanks [@VanTanev](https://github.com/VanTanev)! - Add utility type `EmittedFrom<T>` that extracts `Emitted` type from any type which can emit data

## 4.23.1

### Patch Changes

- [`141c91cf`](https://github.com/statelyai/xstate/commit/141c91cffd1d7c1ec2e82186834cb977b72fb4d4) [#2436](https://github.com/statelyai/xstate/pull/2436) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue where, when using `model.createMachine`, state's context was incorrectly inferred as `any` after refinement with `.matches(...)`, e.g.

  ```ts
  // `state.context` became `any` erroneously
  if (state.matches("inactive")) {
    console.log(state.context.count);
  }
  ```

## 4.23.0

### Minor Changes

- [`7dc7ceb8`](https://github.com/statelyai/xstate/commit/7dc7ceb8707569b48ceb35069125763a701a0a58) [#2379](https://github.com/statelyai/xstate/pull/2379) Thanks [@davidkpiano](https://github.com/statelyai)! - There is a new `.preserveActionOrder` (default: `false`) setting in the machine configuration that preserves the order of actions when set to `true`. Normally, actions are executed in order _except_ for `assign(...)` actions, which are prioritized and executed first. When `.preserveActionOrder` is set to `true`, `assign(...)` actions will _not_ be prioritized, and will instead run in order. As a result, actions will capture the **intermediate `context` values** instead of the resulting `context` value from all `assign(...)` actions.

  ```ts
  // With `.preserveActionOrder: true`
  const machine = createMachine({
    context: { count: 0 },
    entry: [
      (ctx) => console.log(ctx.count), // 0
      assign({ count: (ctx) => ctx.count + 1 }),
      (ctx) => console.log(ctx.count), // 1
      assign({ count: (ctx) => ctx.count + 1 }),
      (ctx) => console.log(ctx.count), // 2
    ],
    preserveActionOrder: true,
  });

  // With `.preserveActionOrder: false` (default)
  const machine = createMachine({
    context: { count: 0 },
    entry: [
      (ctx) => console.log(ctx.count), // 2
      assign({ count: (ctx) => ctx.count + 1 }),
      (ctx) => console.log(ctx.count), // 2
      assign({ count: (ctx) => ctx.count + 1 }),
      (ctx) => console.log(ctx.count), // 2
    ],
    // preserveActionOrder: false
  });
  ```

### Patch Changes

- [`4e305372`](https://github.com/statelyai/xstate/commit/4e30537266eb082ccd85f050c9372358247b4167) [#2361](https://github.com/statelyai/xstate/pull/2361) Thanks [@woutermont](https://github.com/woutermont)! - Add type for `Symbol.observable` to the `Interpreter` to improve the compatibility with RxJS.

- [`1def6cf6`](https://github.com/statelyai/xstate/commit/1def6cf6109867a87b4323ee83d20a9ee0c49d7b) [#2374](https://github.com/statelyai/xstate/pull/2374) Thanks [@davidkpiano](https://github.com/statelyai)! - Existing actors can now be identified in `spawn(...)` calls by providing an `id`. This allows them to be referenced by string:

  ```ts
  const machine = createMachine({
    context: () => ({
      someRef: spawn(someExistingRef, "something"),
    }),
    on: {
      SOME_EVENT: {
        actions: send("AN_EVENT", { to: "something" }),
      },
    },
  });
  ```

- [`da6861e3`](https://github.com/statelyai/xstate/commit/da6861e34a2b28bf6eeaa7c04a2d4cf9a90f93f1) [#2391](https://github.com/statelyai/xstate/pull/2391) Thanks [@davidkpiano](https://github.com/statelyai)! - There are two new helper types for extracting `context` and `event` types:
  - `ContextFrom<T>` which extracts the `context` from any type that uses context
  - `EventFrom<T>` which extracts the `event` type (which extends `EventObject`) from any type which uses events

## 4.22.0

### Minor Changes

- [`1b32aa0d`](https://github.com/statelyai/xstate/commit/1b32aa0d3a0eca11ffcb7ec9d710eb8828107aa0) [#2356](https://github.com/statelyai/xstate/pull/2356) Thanks [@davidkpiano](https://github.com/statelyai)! - The model created from `createModel(...)` now provides a `.createMachine(...)` method that does not require passing any generic type parameters:

  ```diff
  const model = createModel(/* ... */);

  -const machine = createMachine<typeof model>(/* ... */);
  +const machine = model.createMachine(/* ... */);
  ```

- [`432b60f7`](https://github.com/statelyai/xstate/commit/432b60f7bcbcee9510e0d86311abbfd75b1a674e) [#2280](https://github.com/statelyai/xstate/pull/2280) Thanks [@davidkpiano](https://github.com/statelyai)! - Actors can now be invoked/spawned from reducers using the `fromReducer(...)` behavior creator:

  ```ts
  import { fromReducer } from "xstate/lib/behaviors";

  type CountEvent = { type: "INC" } | { type: "DEC" };

  const countReducer = (count: number, event: CountEvent): number => {
    if (event.type === "INC") {
      return count + 1;
    } else if (event.type === "DEC") {
      return count - 1;
    }

    return count;
  };

  const countMachine = createMachine({
    invoke: {
      id: "count",
      src: () => fromReducer(countReducer, 0),
    },
    on: {
      INC: {
        actions: forwardTo("count"),
      },
      DEC: {
        actions: forwardTo("count"),
      },
    },
  });
  ```

- [`f9bcea2c`](https://github.com/statelyai/xstate/commit/f9bcea2ce909ac59fcb165b352a7b51a8b29a56d) [#2366](https://github.com/statelyai/xstate/pull/2366) Thanks [@davidkpiano](https://github.com/statelyai)! - Actors can now be spawned directly in the initial `machine.context` using lazy initialization, avoiding the need for intermediate states and unsafe typings for immediately spawned actors:

  ```ts
  const machine = createMachine<{ ref: ActorRef<SomeEvent> }>({
    context: () => ({
      ref: spawn(anotherMachine, "some-id"), // spawn immediately!
    }),
    // ...
  });
  ```

## 4.20.2

### Patch Changes

- [`1ef29e83`](https://github.com/statelyai/xstate/commit/1ef29e83e14331083279d50fd3a8907eb63793eb) [#2343](https://github.com/statelyai/xstate/pull/2343) Thanks [@davidkpiano](https://github.com/statelyai)! - Eventless ("always") transitions will no longer be ignored if an event is sent to a machine in a state that does not have any enabled transitions for that event.

## 4.20.1

### Patch Changes

- [`99bc5fb9`](https://github.com/statelyai/xstate/commit/99bc5fb9d1d7be35f4c767dcbbf5287755b306d0) [#2275](https://github.com/statelyai/xstate/pull/2275) Thanks [@davidkpiano](https://github.com/statelyai)! - The `SpawnedActorRef` TypeScript interface has been deprecated in favor of a unified `ActorRef` interface, which contains the following:

  ```ts
  interface ActorRef<
    TEvent extends EventObject,
    TEmitted = any,
  > extends Subscribable<TEmitted> {
    send: (event: TEvent) => void;
    id: string;
    subscribe(observer: Observer<T>): Subscription;
    subscribe(
      next: (value: T) => void,
      error?: (error: any) => void,
      complete?: () => void,
    ): Subscription;
    getSnapshot: () => TEmitted | undefined;
  }
  ```

  For simpler actor-ref-like objects, the `BaseActorRef<TEvent>` interface has been introduced.

  ```ts
  interface BaseActorRef<TEvent extends EventObject> {
    send: (event: TEvent) => void;
  }
  ```

- [`38e6a5e9`](https://github.com/statelyai/xstate/commit/38e6a5e98a1dd54b4f2ef96942180ec0add88f2b) [#2334](https://github.com/statelyai/xstate/pull/2334) Thanks [@davidkpiano](https://github.com/statelyai)! - When using a model type in `createMachine<typeof someModel>(...)`, TypeScript will no longer compile machines that are missing the `context` property in the machine configuration:

  ```ts
  const machine = createMachine<typeof someModel>({
    // missing context - will give a TS error!
    // context: someModel.initialContext,
    initial: "somewhere",
    states: {
      somewhere: {},
    },
  });
  ```

- [`5f790ba5`](https://github.com/statelyai/xstate/commit/5f790ba5478cb733a59e3b0603e8976c11bcdd04) [#2320](https://github.com/statelyai/xstate/pull/2320) Thanks [@davidkpiano](https://github.com/statelyai)! - The typing for `InvokeCallback` have been improved for better event constraints when using the `sendBack` parameter of invoked callbacks:

  ```ts
  invoke: () => (sendBack, receive) => {
    // Will now be constrained to events that the parent machine can receive
    sendBack({ type: "SOME_EVENT" });
  };
  ```

- [`2de3ec3e`](https://github.com/statelyai/xstate/commit/2de3ec3e994e0deb5a142aeac15e1eddeb18d1e1) [#2272](https://github.com/statelyai/xstate/pull/2272) Thanks [@davidkpiano](https://github.com/statelyai)! - The `state.meta` value is now calculated directly from `state.configuration`. This is most useful when starting a service from a persisted state:

  ```ts
    const machine = createMachine({
      id: 'test',
      initial: 'first',
      states: {
        first: {
          meta: {
            name: 'first state'
          }
        },
        second: {
          meta: {
            name: 'second state'
          }
        }
      }
    });

    const service = interpret(machine);

    service.start('second'); // `meta` will be computed

    // the state will have
    // meta: {
    //   'test.second': {
    //     name: 'second state'
    //   }
    // }
  });
  ```

## 4.20.0

### Minor Changes

- [`28059b9f`](https://github.com/statelyai/xstate/commit/28059b9f09926d683d80b7d816f5b703c0667a9f) [#2197](https://github.com/statelyai/xstate/pull/2197) Thanks [@davidkpiano](https://github.com/statelyai)! - All spawned and invoked actors now have a `.getSnapshot()` method, which allows you to retrieve the latest value emitted from that actor. That value may be `undefined` if no value has been emitted yet.

  ```js
  const machine = createMachine({
    context: {
      promiseRef: null,
    },
    initial: "pending",
    states: {
      pending: {
        entry: assign({
          promiseRef: () => spawn(fetch(/* ... */), "some-promise"),
        }),
      },
    },
  });

  const service = interpret(machine)
    .onTransition((state) => {
      // Read promise value synchronously
      const resolvedValue = state.context.promiseRef?.getSnapshot();
      // => undefined (if promise not resolved yet)
      // => { ... } (resolved data)
    })
    .start();

  // ...
  ```

### Patch Changes

- [`4ef03465`](https://github.com/statelyai/xstate/commit/4ef03465869e27dc878ec600661c9253d90f74f0) [#2240](https://github.com/statelyai/xstate/pull/2240) Thanks [@VanTanev](https://github.com/VanTanev)! - Preserve StateMachine type when .withConfig() and .withContext() modifiers are used on a machine.

## 4.19.2

### Patch Changes

- [`18789aa9`](https://github.com/statelyai/xstate/commit/18789aa94669e48b71e2ae22e524d9bbe9dbfc63) [#2107](https://github.com/statelyai/xstate/pull/2107) Thanks [@woutermont](https://github.com/woutermont)! - This update restricts invoked `Subscribable`s to `EventObject`s,
  so that type inference can be done on which `Subscribable`s are
  allowed to be invoked. Existing `MachineConfig`s that invoke
  `Subscribable<any>`s that are not `Subscribable<EventObject>`s
  should be updated accordingly.

- [`38dcec1d`](https://github.com/statelyai/xstate/commit/38dcec1dad60c62cf8c47c88736651483276ff87) [#2149](https://github.com/statelyai/xstate/pull/2149) Thanks [@davidkpiano](https://github.com/statelyai)! - Invocations and entry actions for _combinatorial_ machines (machines with only a single root state) now behave predictably and will not re-execute upon targetless transitions.

## 4.19.1

### Patch Changes

- [`64ab1150`](https://github.com/statelyai/xstate/commit/64ab1150e0a383202f4af1d586b28e081009c929) [#2173](https://github.com/statelyai/xstate/pull/2173) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with tags not being set correctly after sending an event to a machine that didn't result in selecting any transitions.

## 4.19.0

### Minor Changes

- [`4f2f626d`](https://github.com/statelyai/xstate/commit/4f2f626dc84f45bb18ded6dd9aad3b6f6a2190b1) [#2143](https://github.com/statelyai/xstate/pull/2143) Thanks [@davidkpiano](https://github.com/statelyai)! - Tags can now be added to state node configs under the `.tags` property:

  ```js
  const machine = createMachine({
    initial: "green",
    states: {
      green: {
        tags: "go", // single tag
      },
      yellow: {
        tags: "go",
      },
      red: {
        tags: ["stop", "other"], // multiple tags
      },
    },
  });
  ```

  You can query whether a state has a tag via `state.hasTag(tag)`:

  ```js
  const canGo = state.hasTag("go");
  // => `true` if in 'green' or 'red' state
  ```

### Patch Changes

- [`a61d01ce`](https://github.com/statelyai/xstate/commit/a61d01cefab5734adf9bfb167291f5b0ba712684) [#2125](https://github.com/statelyai/xstate/pull/2125) Thanks [@VanTanev](https://github.com/VanTanev)! - In callback invokes, the types of `callback` and `onReceive` are properly scoped to the machine TEvent.

## 4.18.0

### Minor Changes

- [`d0939ec6`](https://github.com/statelyai/xstate/commit/d0939ec60161c34b053cecdaeb277606b5982375) [#2046](https://github.com/statelyai/xstate/pull/2046) Thanks [@SimeonC](https://github.com/SimeonC)! - Allow machines to communicate with the inspector even in production builds.

- [`e37fffef`](https://github.com/statelyai/xstate/commit/e37fffefb742f45765945c02727edfbd5e2f9d47) [#2079](https://github.com/statelyai/xstate/pull/2079) Thanks [@davidkpiano](https://github.com/statelyai)! - There is now support for "combinatorial machines" (state machines that only have one state):

  ```js
  const testMachine = createMachine({
    context: { value: 42 },
    on: {
      INC: {
        actions: assign({ value: (ctx) => ctx.value + 1 }),
      },
    },
  });
  ```

  These machines omit the `initial` and `state` properties, as the entire machine is treated as a single state.

### Patch Changes

- [`6a9247d4`](https://github.com/statelyai/xstate/commit/6a9247d4d3a39e6c8c4724d3368a13fcdef10907) [#2102](https://github.com/statelyai/xstate/pull/2102) Thanks [@VanTanev](https://github.com/VanTanev)! - Provide a convenience type for getting the `Interpreter` type based on the `StateMachine` type by transferring all generic parameters onto it. It can be used like this: `InterpreterFrom<typeof machine>`

## 4.17.1

### Patch Changes

- [`33302814`](https://github.com/statelyai/xstate/commit/33302814c38587d0044afd2ae61a4ff4779416c6) [#2041](https://github.com/statelyai/xstate/pull/2041) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with creatorless models not being correctly matched by `createMachine`'s overload responsible for using model-induced types.

## 4.17.0

### Minor Changes

- [`7763db8d`](https://github.com/statelyai/xstate/commit/7763db8d3615321d03839b2bd31c9b118ddee50c) [#1977](https://github.com/statelyai/xstate/pull/1977) Thanks [@davidkpiano](https://github.com/statelyai)! - The `schema` property has been introduced to the machine config passed into `createMachine(machineConfig)`, which allows you to provide metadata for the following:
  - Context
  - Events
  - Actions
  - Guards
  - Services

  This metadata can be accessed as-is from `machine.schema`:

  ```js
  const machine = createMachine({
    schema: {
      // Example in JSON Schema (anything can be used)
      context: {
        type: "object",
        properties: {
          foo: { type: "string" },
          bar: { type: "number" },
          baz: {
            type: "object",
            properties: {
              one: { type: "string" },
            },
          },
        },
      },
      events: {
        FOO: { type: "object" },
        BAR: { type: "object" },
      },
    },
    // ...
  });
  ```

  Additionally, the new `createSchema()` identity function allows any schema "metadata" to be represented by a specific type, which makes type inference easier without having to specify generic types:

  ```ts
  import { createSchema, createMachine } from "xstate";

  // Both `context` and `events` are inferred in the rest of the machine!
  const machine = createMachine({
    schema: {
      context: createSchema<{ count: number }>(),
      // No arguments necessary
      events: createSchema<{ type: "FOO" } | { type: "BAR" }>(),
    },
    // ...
  });
  ```

- [`5febfe83`](https://github.com/statelyai/xstate/commit/5febfe83a7e5e866c0a4523ea4f86a966af7c50f) [#1955](https://github.com/statelyai/xstate/pull/1955) Thanks [@davidkpiano](https://github.com/statelyai)! - Event creators can now be modeled inside of the 2nd argument of `createModel()`, and types for both `context` and `events` will be inferred properly in `createMachine()` when given the `typeof model` as the first generic parameter.

  ```ts
  import { createModel } from "xstate/lib/model";

  const userModel = createModel(
    // initial context
    {
      name: "David",
      age: 30,
    },
    // creators (just events for now)
    {
      events: {
        updateName: (value: string) => ({ value }),
        updateAge: (value: number) => ({ value }),
        anotherEvent: () => ({}), // no payload
      },
    },
  );

  const machine = createMachine<typeof userModel>({
    context: userModel.initialContext,
    initial: "active",
    states: {
      active: {
        on: {
          updateName: {/* ... */},
          updateAge: {/* ... */},
        },
      },
    },
  });

  const nextState = machine.transition(
    undefined,
    userModel.events.updateName("David"),
  );
  ```

## 4.16.2

### Patch Changes

- [`4194ffe8`](https://github.com/statelyai/xstate/commit/4194ffe84cfe7910e2c183701e36bc5cac5c9bcc) [#1710](https://github.com/statelyai/xstate/pull/1710) Thanks [@davidkpiano](https://github.com/statelyai)! - Stopping an already stopped interpreter will no longer crash. See [#1697](https://github.com/statelyai/xstate/issues/1697) for details.

## 4.16.1

### Patch Changes

- [`af6b7c70`](https://github.com/statelyai/xstate/commit/af6b7c70015db29d84f79dfd29ea0dc221b8f3e6) [#1865](https://github.com/statelyai/xstate/pull/1865) Thanks [@Andarist](https://github.com/Andarist)! - Improved `.matches(value)` inference for typestates containing union types as values.

## 4.16.0

### Minor Changes

- [`d2e328f8`](https://github.com/statelyai/xstate/commit/d2e328f8efad7e8d3500d39976d1153a26e835a3) [#1439](https://github.com/statelyai/xstate/pull/1439) Thanks [@davidkpiano](https://github.com/statelyai)! - An opt-in `createModel()` helper has been introduced to make it easier to work with typed `context` and events.
  - `createModel(initialContext)` creates a `model` object
  - `model.initialContext` returns the `initialContext`
  - `model.assign(assigner, event?)` creates an `assign` action that is properly scoped to the `event` in TypeScript

  See https://github.com/statelyai/xstate/pull/1439 for more details.

  ```js
  import { createMachine } from 'xstate';
  import { createModel } from 'xstate/lib/model'; // opt-in, not part of main build

  interface UserContext {
    name: string;
    age: number;
  }

  type UserEvents =
    | { type: 'updateName'; value: string }
    | { type: 'updateAge'; value: number }

  const userModel = createModel<UserContext, UserEvents>({
    name: 'David',
    age: 30
  });

  const assignName = userModel.assign({
    name: (_, e) => e.value // correctly typed to `string`
  }, 'updateName'); // restrict to 'updateName' event

  const machine = createMachine<UserContext, UserEvents>({
    context: userModel.context,
    initial: 'active',
    states: {
      active: {
        on: {
          updateName: {
            actions: assignName
          }
        }
      }
    }
  });
  ```

## 4.15.4

### Patch Changes

- [`0cb8df9b`](https://github.com/statelyai/xstate/commit/0cb8df9b6c8cd01ada82afe967bf1015e24e75d9) [#1816](https://github.com/statelyai/xstate/pull/1816) Thanks [@Andarist](https://github.com/Andarist)! - `machine.resolveState(state)` calls should resolve to the correct value of `.done` property now.

## 4.15.3

### Patch Changes

- [`63ba888e`](https://github.com/statelyai/xstate/commit/63ba888e19bd2b72f9aad2c9cd36cde297e0ffe5) [#1770](https://github.com/statelyai/xstate/pull/1770) Thanks [@davidkpiano](https://github.com/statelyai)! - Instead of referencing `window` directly, XState now internally calls a `getGlobal()` function that will resolve to the proper `globalThis` value in all environments. This affects the dev tools code only.

## 4.15.2

### Patch Changes

- [`497c543d`](https://github.com/statelyai/xstate/commit/497c543d2980ea1a277b30b340a7bcd3dd0b3cb6) [#1766](https://github.com/statelyai/xstate/pull/1766) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with events received from callback actors not having the appropriate `_event.origin` set.

## 4.15.1

### Patch Changes

- [`8a8cfa32`](https://github.com/statelyai/xstate/commit/8a8cfa32d99aedf11f4af93ba56fa9ba68925c74) [#1704](https://github.com/statelyai/xstate/pull/1704) Thanks [@blimmer](https://github.com/blimmer)! - The default `clock` methods (`setTimeout` and `clearTimeout`) are now invoked properly with the global context preserved for those invocations which matter for some JS environments. More details can be found in the corresponding issue: [#1703](https://github.com/statelyai/xstate/issues/1703).

## 4.15.0

### Minor Changes

- [`6596d0ba`](https://github.com/statelyai/xstate/commit/6596d0ba163341fc43d214b48115536cb4815b68) [#1622](https://github.com/statelyai/xstate/pull/1622) Thanks [@davidkpiano](https://github.com/statelyai)! - Spawned/invoked actors and interpreters are now typed as extending `ActorRef` (e.g., `SpawnedActorRef`) rather than `Actor` or `Interpreter`. This unification of types should make it more straightforward to provide actor types:

  ```diff
  import {
  - Actor
  + ActorRef
  } from 'xstate';

  // ...

  interface SomeContext {
  - server?: Actor;
  + server?: ActorRef<ServerEvent>;
  }
  ```

  It's also easier to specify the type of a spawned/invoked machine with `ActorRefFrom`:

  ```diff
  import {
    createMachine,
  - Actor
  + ActorRefFrom
  } from 'xstate';

  const serverMachine = createMachine<ServerContext, ServerEvent>({
    // ...
  });

  interface SomeContext {
  - server?: Actor; // difficult to type
  + server?: ActorRefFrom<typeof serverMachine>;
  }
  ```

### Patch Changes

- [`75a91b07`](https://github.com/statelyai/xstate/commit/75a91b078a10a86f13edc9eec3ac1d6246607002) [#1692](https://github.com/statelyai/xstate/pull/1692) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with history state entering a wrong state if the most recent visit in its parent has been caused by a transient transition.

## 4.14.1

### Patch Changes

- [`02c76350`](https://github.com/statelyai/xstate/commit/02c763504da0808eeb281587981a5baf8ba884a1) [#1656](https://github.com/statelyai/xstate/pull/1656) Thanks [@Andarist](https://github.com/Andarist)! - Exit actions will now be properly called when a service gets canceled by calling its `stop` method.

## 4.14.0

### Minor Changes

- [`119db8fb`](https://github.com/statelyai/xstate/commit/119db8fbccd08f899e1275a502d8c4c51b5a130e) [#1577](https://github.com/statelyai/xstate/pull/1577) Thanks [@davidkpiano](https://github.com/statelyai)! - Expressions can now be used in the `stop()` action creator:

  ```js
  // ...
  actions: stop((context) => context.someActor);
  ```

### Patch Changes

- [`8c78e120`](https://github.com/statelyai/xstate/commit/8c78e1205a729d933e30db01cd4260d82352a9be) [#1570](https://github.com/statelyai/xstate/pull/1570) Thanks [@davidkpiano](https://github.com/statelyai)! - The return type of `spawn(machine)` will now be `Actor<State<TContext, TEvent>, TEvent>`, which is a supertype of `Interpreter<...>`.

- [`602687c2`](https://github.com/statelyai/xstate/commit/602687c235c56cca552c2d5a9d78adf224f522d8) [#1566](https://github.com/statelyai/xstate/pull/1566) Thanks [@davidkpiano](https://github.com/statelyai)! - Exit actions will now be properly called when an invoked machine reaches its final state. See [#1109](https://github.com/statelyai/xstate/issues/1109) for more details.

- [`6e44d02a`](https://github.com/statelyai/xstate/commit/6e44d02ad03af4041046120dd6c975e3b5b3772a) [#1553](https://github.com/statelyai/xstate/pull/1553) Thanks [@davidkpiano](https://github.com/statelyai)! - The `state.children` property now properly shows all spawned and invoked actors. See [#795](https://github.com/statelyai/xstate/issues/795) for more details.

- [`72b0880e`](https://github.com/statelyai/xstate/commit/72b0880e6444ae009adca72088872bb5c0760ce3) [#1504](https://github.com/statelyai/xstate/pull/1504) Thanks [@Andarist](https://github.com/Andarist)! - Added `status` property on the `Interpreter` - this can be used to differentiate not started, running and stopped interpreters. This property is best compared to values on the new `InterpreterStatus` export.

## 4.13.0

### Minor Changes

- [`f51614df`](https://github.com/statelyai/xstate/commit/f51614dff760cfe4511c0bc7cca3d022157c104c) [#1409](https://github.com/statelyai/xstate/pull/1409) Thanks [@jirutka](https://github.com/jirutka)! - Fix type `ExtractStateValue` so that it generates a type actually describing a `State.value`

### Patch Changes

- [`b1684ead`](https://github.com/statelyai/xstate/commit/b1684eadb1f859db5c733b8d403afc825c294948) [#1402](https://github.com/statelyai/xstate/pull/1402) Thanks [@Andarist](https://github.com/Andarist)! - Improved TypeScript type-checking performance a little bit by using distributive conditional type within `TransitionsConfigArray` declarations instead of a mapped type. Kudos to [@amcasey](https://github.com/amcasey), some discussion around this can be found [here](https://github.com/microsoft/TypeScript/issues/39826#issuecomment-675790689)

- [`ad3026d4`](https://github.com/statelyai/xstate/commit/ad3026d4309e9a1c719e09fd8c15cdfefce22055) [#1407](https://github.com/statelyai/xstate/pull/1407) Thanks [@tomenden](https://github.com/tomenden)! - Fixed an issue with not being able to run XState in Web Workers due to assuming that `window` or `global` object is available in the executing environment, but none of those are actually available in the Web Workers context.

- [`4e949ec8`](https://github.com/statelyai/xstate/commit/4e949ec856349062352562c825beb0654e528f81) [#1401](https://github.com/statelyai/xstate/pull/1401) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with spawned actors being spawned multiple times when they got spawned in an initial state of a child machine that is invoked in the initial state of a parent machine.

  <details>
  <summary>
  Illustrating example for curious readers.
  </summary>

  ```js
  const child = createMachine({
    initial: "bar",
    context: {},
    states: {
      bar: {
        entry: assign({
          promise: () => {
            return spawn(() => Promise.resolve("answer"));
          },
        }),
      },
    },
  });

  const parent = createMachine({
    initial: "foo",
    states: {
      foo: {
        invoke: {
          src: child,
          onDone: "end",
        },
      },
      end: { type: "final" },
    },
  });

  interpret(parent).start();
  ```

  </details>

## 4.12.0

### Minor Changes

- [`b72e29dd`](https://github.com/statelyai/xstate/commit/b72e29dd728b4c1be4bdeaec93909b4e307db5cf) [#1354](https://github.com/statelyai/xstate/pull/1354) Thanks [@davidkpiano](https://github.com/statelyai)! - The `Action` type was simplified, and as a result, you should see better TypeScript performance.

- [`4dbabfe7`](https://github.com/statelyai/xstate/commit/4dbabfe7d5ba154e852b4d460a2434c6fc955726) [#1320](https://github.com/statelyai/xstate/pull/1320) Thanks [@davidkpiano](https://github.com/statelyai)! - The `invoke.src` property now accepts an object that describes the invoke source with its `type` and other related metadata. This can be read from the `services` option in the `meta.src` argument:

  ```js
  const machine = createMachine(
    {
      initial: "searching",
      states: {
        searching: {
          invoke: {
            src: {
              type: "search",
              endpoint: "example.com",
            },
            // ...
          },
          // ...
        },
      },
    },
    {
      services: {
        search: (context, event, { src }) => {
          console.log(src);
          // => { endpoint: 'example.com' }
        },
      },
    },
  );
  ```

  Specifying a string for `invoke.src` will continue to work the same; e.g., if `src: 'search'` was specified, this would be the same as `src: { type: 'search' }`.

- [`8662e543`](https://github.com/statelyai/xstate/commit/8662e543393de7e2f8a6d92ff847043781d10f4d) [#1317](https://github.com/statelyai/xstate/pull/1317) Thanks [@Andarist](https://github.com/Andarist)! - All `TTypestate` type parameters default to `{ value: any; context: TContext }` now and the parametrized type is passed correctly between various types which results in more accurate types involving typestates.

### Patch Changes

- [`3ab3f25e`](https://github.com/statelyai/xstate/commit/3ab3f25ea297e4d770eef512e9583475c943845d) [#1285](https://github.com/statelyai/xstate/pull/1285) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with initial state of invoked machines being read without custom data passed to them which could lead to a crash when evaluating transient transitions for the initial state.

- [`a7da1451`](https://github.com/statelyai/xstate/commit/a7da14510fd1645ad041836b567771edb5b90827) [#1290](https://github.com/statelyai/xstate/pull/1290) Thanks [@davidkpiano](https://github.com/statelyai)! - The "Attempted to spawn an Actor [...] outside of a service. This will have no effect." warnings are now silenced for "lazily spawned" actors, which are actors that aren't immediately active until the function that creates them are called:

  ```js
  // ⚠️ "active" actor - will warn
  spawn(somePromise);

  // 🕐 "lazy" actor - won't warn
  spawn(() => somePromise);

  // 🕐 machines are also "lazy" - won't warn
  spawn(someMachine);
  ```

  It is recommended that all `spawn(...)`-ed actors are lazy, to avoid accidentally initializing them e.g., when reading `machine.initialState` or calculating otherwise pure transitions. In V5, this will be enforced.

- [`c1f3d260`](https://github.com/statelyai/xstate/commit/c1f3d26069ee70343f8045a48411e02a68f98cbd) [#1317](https://github.com/statelyai/xstate/pull/1317) Thanks [@Andarist](https://github.com/Andarist)! - Fixed a type returned by a `raise` action - it's now `RaiseAction<TEvent> | SendAction<TContext, AnyEventObject, TEvent>` instead of `RaiseAction<TEvent> | SendAction<TContext, TEvent, TEvent>`. This makes it compatible in a broader range of scenarios.

- [`8270d5a7`](https://github.com/statelyai/xstate/commit/8270d5a76c71add3a5109e069bd85716b230b5d4) [#1372](https://github.com/statelyai/xstate/pull/1372) Thanks [@christianchown](https://github.com/christianchown)! - Narrowed the `ServiceConfig` type definition to use a specific event type to prevent compilation errors on strictly-typed `MachineOptions`.

- [`01e3e2dc`](https://github.com/statelyai/xstate/commit/01e3e2dcead63dce3eef5ab745395584efbf05fa) [#1320](https://github.com/statelyai/xstate/pull/1320) Thanks [@davidkpiano](https://github.com/statelyai)! - The JSON definition for `stateNode.invoke` objects will no longer include the `onDone` and `onError` transitions, since those transitions are already merged into the `transitions` array. This solves the issue of reviving a serialized machine from JSON, where before, the `onDone` and `onError` transitions for invocations were wrongly duplicated.

## 4.11.0

### Minor Changes

- [`36ed8d0a`](https://github.com/statelyai/xstate/commit/36ed8d0a3adf5b7fd187b0abe198220398e8b056) [#1262](https://github.com/statelyai/xstate/pull/1262) Thanks [@Andarist](https://github.com/Andarist)! - Improved type inference for `InvokeConfig['data']`. This has required renaming `data` property on `StateNode` instances to `doneData`. This property was never meant to be a part of the public API, so we don't consider this to be a breaking change.

- [`2c75ab82`](https://github.com/statelyai/xstate/commit/2c75ab822e49cb1a23c1e14eb7bd04548ab143eb) [#1219](https://github.com/statelyai/xstate/pull/1219) Thanks [@davidkpiano](https://github.com/statelyai)! - The resolved value of the `invoke.data` property is now available in the "invoke meta" object, which is passed as the 3rd argument to the service creator in `options.services`. This will work for all types of invoked services now, including promises, observables, and callbacks.

  ```js
  const machine = createMachine({
    initial: 'pending',
    context: {
      id: 42
    },
    states: {
      pending: {
        invoke: {
          src: 'fetchUser',
          data: {
            userId: (context) => context.id
          },
          onDone: 'success'
        }
      },
      success: {
        type: 'final'
      }
    }
  },
  {
    services: {
      fetchUser: (ctx, _, { data }) => {
        return fetch(`some/api/user/${data.userId}`)
          .then(response => response.json());
      }
    }
  }
  ```

- [`a6c78ae9`](https://github.com/statelyai/xstate/commit/a6c78ae960acba36b61a41a5d154ea59908010b0) [#1249](https://github.com/statelyai/xstate/pull/1249) Thanks [@davidkpiano](https://github.com/statelyai)! - New property introduced for eventless (transient) transitions: **`always`**, which indicates a transition that is always taken when in that state. Empty string transition configs for [transient transitions](https://xstate.js.org/docs/guides/transitions.html#transient-transitions) are deprecated in favor of `always`:

  ```diff
  // ...
  states: {
    playing: {
  +   always: [
  +     { target: 'win', cond: 'didPlayerWin' },
  +     { target: 'lose', cond: 'didPlayerLose' },
  +   ],
      on: {
        // ⚠️ Deprecation warning
  -     '': [
  -       { target: 'win', cond: 'didPlayerWin' },
  -       { target: 'lose', cond: 'didPlayerLose' },
  -     ]
      }
    }
  }
  // ...
  ```

  The old empty string syntax (`'': ...`) will continue to work until V5.

### Patch Changes

- [`36ed8d0a`](https://github.com/statelyai/xstate/commit/36ed8d0a3adf5b7fd187b0abe198220398e8b056) [#1262](https://github.com/statelyai/xstate/pull/1262) Thanks [@Andarist](https://github.com/Andarist)! - `StateMachine<any, any, any>` is no longer a part of the `InvokeConfig` type, but rather it creates a union with `InvokeConfig` in places where it is needed. This change shouldn't affect consumers' code.

## 4.10.0

### Minor Changes

- [`0133954`](https://github.com/statelyai/xstate/commit/013395463b955e950ab24cb4be51faf524b0de6e) [#1178](https://github.com/statelyai/xstate/pull/1178) Thanks [@davidkpiano](https://github.com/statelyai)! - The types for the `send()` and `sendParent()` action creators have been changed to fix the issue of only being able to send events that the machine can receive. In reality, a machine can and should send events to other actors that it might not be able to receive itself. See [#711](https://github.com/statelyai/xstate/issues/711) for more information.

- [`a1f1239`](https://github.com/statelyai/xstate/commit/a1f1239e20e05e338ed994d031e7ef6f2f09ad68) [#1189](https://github.com/statelyai/xstate/pull/1189) Thanks [@davidkpiano](https://github.com/statelyai)! - Previously, `state.matches(...)` was problematic because it was casting `state` to `never` if it didn't match the state value. This is now fixed by making the `Typestate` resolution more granular.

- [`dbc6a16`](https://github.com/statelyai/xstate/commit/dbc6a161c068a3e12dd12452b68a66fe3f4fb8eb) [#1183](https://github.com/statelyai/xstate/pull/1183) Thanks [@davidkpiano](https://github.com/statelyai)! - Actions from a restored state provided as a custom initial state to `interpret(machine).start(initialState)` are now executed properly. See #1174 for more information.

### Patch Changes

- [`a10d604`](https://github.com/statelyai/xstate/commit/a10d604a6afcf39048b02be5436acdd197f16c2b) [#1176](https://github.com/statelyai/xstate/pull/1176) Thanks [@itfarrier](https://github.com/itfarrier)! - Fix passing state schema into State generic

- [`326db72`](https://github.com/statelyai/xstate/commit/326db725e50f7678af162626c6c7491e4364ec07) [#1185](https://github.com/statelyai/xstate/pull/1185) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with invoked service not being correctly started if other service got stopped in a subsequent microstep (in response to raised or null event).

- [`c3a496e`](https://github.com/statelyai/xstate/commit/c3a496e1f92ec27db0643fd1ddc32d683db4e751) [#1160](https://github.com/statelyai/xstate/pull/1160) Thanks [@davidkpiano](https://github.com/statelyai)! - Delayed transitions defined using `after` were previously causing a circular dependency when the machine was converted using `.toJSON()`. This has now been fixed.

- [`e16e48e`](https://github.com/statelyai/xstate/commit/e16e48e05e6243a3eacca58a13d3e663cd641f55) [#1153](https://github.com/statelyai/xstate/pull/1153) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with `choose` and `pure` not being able to use actions defined in options.

- [`d496ecb`](https://github.com/statelyai/xstate/commit/d496ecb11b26011f2382d1ce6c4433284a7b3e9b) [#1165](https://github.com/statelyai/xstate/pull/1165) Thanks [@davidkpiano](https://github.com/statelyai)! - XState will now warn if you define an `.onDone` transition on the root node. Root nodes which are "done" represent the machine being in its final state, and can no longer accept any events. This has been reported as confusing in [#1111](https://github.com/statelyai/xstate/issues/1111).

## 4.9.1

### Patch Changes

- [`8a97785`](https://github.com/statelyai/xstate/commit/8a97785055faaeb1b36040dd4dc04e3b90fa9ec2) [#1137](https://github.com/statelyai/xstate/pull/1137) Thanks [@davidkpiano](https://github.com/statelyai)! - Added docs for the `choose()` and `pure()` action creators, as well as exporting the `pure()` action creator in the `actions` object.

- [`e65dee9`](https://github.com/statelyai/xstate/commit/e65dee928fea60df1e9f83c82fed8102dfed0000) [#1131](https://github.com/statelyai/xstate/pull/1131) Thanks [@wKovacs64](https://github.com/wKovacs64)! - Include the new `choose` action in the `actions` export from the `xstate` core package. This was missed in v4.9.0.

## 4.9.0

### Minor Changes

- [`f3ff150`](https://github.com/statelyai/xstate/commit/f3ff150f7c50f402704d25cdc053b76836e447e3) [#1103](https://github.com/statelyai/xstate/pull/1103) Thanks [@davidkpiano](https://github.com/statelyai)! - Simplify the `TransitionConfigArray` and `TransitionConfigMap` types in order to fix excessively deep type instantiation TypeScript reports. This addresses [#1015](https://github.com/statelyai/xstate/issues/1015).

- [`6c47b66`](https://github.com/statelyai/xstate/commit/6c47b66c3289ff161dc96d9b246873f55c9e18f2) [#1076](https://github.com/statelyai/xstate/pull/1076) Thanks [@Andarist](https://github.com/Andarist)! - Added support for conditional actions. It's possible now to have actions executed based on conditions using following:

  ```js
  entry: [
    choose([
      { cond: (ctx) => ctx > 100, actions: raise("TOGGLE") },
      {
        cond: "hasMagicBottle",
        actions: [assign((ctx) => ({ counter: ctx.counter + 1 }))],
      },
      { actions: ["fallbackAction"] },
    ]),
  ];
  ```

  It works very similar to the if-else syntax where only the first matched condition is causing associated actions to be executed and the last ones can be unconditional (serving as a general fallback, just like else branch).

### Patch Changes

- [`1a129f0`](https://github.com/statelyai/xstate/commit/1a129f0f35995981c160d756a570df76396bfdbd) [#1073](https://github.com/statelyai/xstate/pull/1073) Thanks [@Andarist](https://github.com/Andarist)! - Cleanup internal structures upon receiving termination events from spawned actors.

- [`e88aa18`](https://github.com/statelyai/xstate/commit/e88aa18431629e1061b74dfd4a961b910e274e0b) [#1085](https://github.com/statelyai/xstate/pull/1085) Thanks [@Andarist](https://github.com/Andarist)! - Fixed an issue with data expressions of root's final nodes being called twice.

- [`88b17b2`](https://github.com/statelyai/xstate/commit/88b17b2476ff9a0fbe810df9d00db32c2241cd6e) [#1090](https://github.com/statelyai/xstate/pull/1090) Thanks [@rjdestigter](https://github.com/rjdestigter)! - This change carries forward the typestate type information encoded in the arguments of the following functions and assures that the return type also has the same typestate type information:
  - Cloned state machine returned by `.withConfig`.
  - `.state` getter defined for services.
  - `start` method of services.

- [`d5f622f`](https://github.com/statelyai/xstate/commit/d5f622f68f4065a2615b5a4a1caae6b508b4840e) [#1069](https://github.com/statelyai/xstate/pull/1069) Thanks [@davidkpiano](https://github.com/statelyai)! - Loosened event type for `SendAction<TContext, AnyEventObject>`

## 4.8.0

### Minor Changes

- [`55aa589`](https://github.com/statelyai/xstate/commit/55aa589648a9afbd153e8b8e74cbf2e0ebf573fb) [#960](https://github.com/statelyai/xstate/pull/960) Thanks [@davidkpiano](https://github.com/statelyai)! - The machine can now be safely JSON-serialized, using `JSON.stringify(machine)`. The shape of this serialization is defined in `machine.schema.json` and reflected in `machine.definition`.

  Note that `onEntry` and `onExit` have been deprecated in the definition in favor of `entry` and `exit`.

### Patch Changes

- [`1ae31c1`](https://github.com/statelyai/xstate/commit/1ae31c17dc81fb63e699b4b9bf1cf4ead023001d) [#1023](https://github.com/statelyai/xstate/pull/1023) Thanks [@Andarist](https://github.com/Andarist)! - Fixed memory leak - `State` objects had been retained in closures.

## 4.7.8

### Patch Changes

- [`520580b`](https://github.com/statelyai/xstate/commit/520580b4af597f7c83c329757ae972278c2d4494) [#967](https://github.com/statelyai/xstate/pull/967) Thanks [@andrewgordstewart](https://github.com/andrewgordstewart)! - Add context & event types to InvokeConfig

## 4.7.7

### Patch Changes

- [`c8db035`](https://github.com/statelyai/xstate/commit/c8db035b90a7ab4a557359d493d3dd7973dacbdd) [#936](https://github.com/statelyai/xstate/pull/936) Thanks [@davidkpiano](https://github.com/statelyai)! - The `escalate()` action can now take in an expression, which will be evaluated against the `context`, `event`, and `meta` to return the error data.

- [`2a3fea1`](https://github.com/statelyai/xstate/commit/2a3fea18dcd5be18880ad64007d44947cc327d0d) [#952](https://github.com/statelyai/xstate/pull/952) Thanks [@davidkpiano](https://github.com/statelyai)! - The typings for the raise() action have been fixed to allow any event to be raised. This typed behavior will be refined in version 5, to limit raised events to those that the machine accepts.

- [`f86d419`](https://github.com/statelyai/xstate/commit/f86d41979ed108e2ac4df63299fc16f798da69f7) [#957](https://github.com/statelyai/xstate/pull/957) Thanks [@Andarist](https://github.com/Andarist)! - Fixed memory leak - each created service has been registered in internal map but it was never removed from it. Registration has been moved to a point where Interpreter is being started and it's deregistered when it is being stopped.

## 4.7.6

### Patch Changes

- dae8818: Typestates are now propagated to interpreted services.

## 4.7.5

### Patch Changes

- 6b3d767: Fixed issue with delayed transitions scheduling a delayed event for each transition defined for a single delay.

## 4.7.4

### Patch Changes

- 9b043cd: The initial state is now cached inside of the service instance instead of the machine, which was the previous (faulty) strategy. This will prevent entry actions on initial states from being called more than once, which is important for ensuring that actors are not spawned more than once.

## 4.7.3

### Patch Changes

- 2b134eee: Fixed issue with events being forwarded to children after being processed by the current machine. Events are now always forwarded first.
- 2b134eee: Fixed issue with not being able to spawn an actor when processing an event batch.
