import { expect, it } from 'vitest';
import {
  createAsyncLogic,
  createMachine,
  createStepLogic,
  InvalidSnapshotError,
  machineVersions,
  stopActor,
  types,
  type AnyEventObject,
  type AnyActor,
  type AnyActorLogic
} from '../src/index.ts';
import {
  createDurable,
  type DurableExecutionAdapter
} from '../src/durable/index.ts';
import { deliverEvent } from '../src/runtimeHelpers.ts';

// Fixtures adapted from #5870 by @merrywhether.
const worker = createMachine({
  initial: 'waiting',
  states: {
    waiting: { on: { WORK: { target: 'finished' } } },
    finished: { type: 'final' }
  }
});
const parent = createMachine({
  id: 'parent',
  version: '1',
  actors: { worker },
  initial: 'working',
  states: {
    working: {
      invoke: { id: 'worker', src: 'worker', onDone: { target: 'success' } },
      on: {
        GO: ({ children }, enq) =>
          enq.sendTo(children.worker, { type: 'WORK' }),
        RESTART: { target: 'working', reenter: true },
        EXIT: { target: 'idle' }
      }
    },
    success: { on: { NEXT: { target: 'working' } } },
    idle: {}
  }
});

function adapter(
  executionId?: string,
  transitionIndex?: number
): DurableExecutionAdapter<AnyActorLogic> {
  return {
    executionId,
    transitionIndex,
    executeAction: (action) => action.exec(),
    waitForEvent: () => ({ type: 'PING' }),
    spawnActor: () => {},
    startActor: (actor) => {
      actor.start();
    },
    stopActor,
    sendEvent: deliverEvent
  };
}

function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

async function completedChild(executionId?: string) {
  const execution = createDurable(parent, adapter(executionId));
  let [snapshot, effects] = execution.initialTransition();
  await execution.executeEffects(effects);
  [snapshot, effects] = execution.transition(snapshot, { type: 'GO' });
  await execution.executeEffects(effects);
  return { execution, snapshot };
}

it.each([undefined, 'pinned'])(
  'resumes a child completion captured before the checkpoint (executionId %s)',
  async (executionId) => {
    const { execution, snapshot } = await completedChild(executionId);
    const checkpoint = roundTrip(execution.checkpoint(snapshot));
    expect(checkpoint.nextTransitionIndex).toBe(2);
    expect(checkpoint.inbox).toEqual([
      {
        event: expect.objectContaining({
          type: 'xstate.done.actor',
          actorId: 'worker'
        }),
        source: { '@actor': 'parent/worker' }
      }
    ]);

    const resumed = createDurable(parent, adapter(executionId));
    let [restored, effects] = resumed.restore(checkpoint);
    expect(resumed.nextTransitionIndex).toBe(2);
    await resumed.executeEffects(effects);
    const event = await resumed.waitForEvent();
    expect(event.type).toBe('xstate.done.actor');
    [restored] = resumed.transition(restored, event);
    expect(restored.value).toBe('success');
  }
);

it('matches only the next worker completion after repeated restores', async () => {
  const { execution, snapshot } = await completedChild('queue');
  const first = await execution.waitForEvent();
  const [done] = execution.transition(snapshot, first);
  const checkpoint = roundTrip(execution.checkpoint(done));
  expect(checkpoint.inbox).toEqual([]);
  expect(checkpoint.snapshot).toMatchObject({ children: {} });

  const [next, start] = execution.transition(done, { type: 'NEXT' });
  await execution.executeEffects(start);
  const [, work] = execution.transition(next, { type: 'GO' });
  await execution.executeEffects(work);
  const second = await execution.waitForEvent();

  const resumed = createDurable(parent, adapter('queue'));
  const [ready] = resumed.restore(checkpoint);
  const replay = createDurable(parent, adapter('queue'));
  const [again] = replay.restore(roundTrip(resumed.checkpoint(ready)));
  const [working] = replay.transition(again, { type: 'NEXT' });
  const [stale] = replay.transition(working, first);
  expect(stale.value).toBe('working');
  const [accepted] = replay.transition(stale, second);
  expect(accepted.value).toBe('success');
  const [third] = replay.transition(accepted, { type: 'NEXT' });
  expect(replay.transition(third, second)[0].value).toBe('working');
});

it('replays equal-length journals without rerunning the provider', async () => {
  let calls = 0;
  const job = createAsyncLogic({
    id: 'job',
    run: async () => ++calls
  });
  const queue = createMachine({
    id: 'queue',
    version: '1',
    actors: { job },
    initial: 'busy',
    states: {
      busy: { invoke: { id: 'slot', src: 'job', onDone: { target: 'ready' } } },
      ready: { on: { NEXT: { target: 'busy' }, SKIP: { target: 'ready' } } }
    }
  });
  async function history(extra: boolean) {
    const live = createDurable(queue, adapter('queue'));
    let [state, effects] = live.initialTransition();
    await live.executeEffects(effects);
    const first = await live.waitForEvent();
    for (const event of [first, { type: extra ? 'NEXT' : 'SKIP' }]) {
      [state, effects] = live.transition(state, event);
      await live.executeEffects(effects);
    }
    [state, effects] = live.transition(
      state,
      extra ? await live.waitForEvent() : { type: 'SKIP' }
    );
    await live.executeEffects(effects);
    const checkpoint = roundTrip(live.checkpoint(state));
    const [active, start] = live.transition(state, { type: 'NEXT' });
    await live.executeEffects(start);
    const current = await live.waitForEvent();
    const before = calls;
    const replay = createDurable(queue, adapter('queue'));
    const [ready] = replay.restore(checkpoint);
    const [next] = replay.transition(ready, { type: 'NEXT' });
    expect(next.children.slot!.sessionId).toBe(active.children.slot!.sessionId);
    expect(replay.transition(next, first)[0].value).toBe('busy');
    expect(replay.transition(next, current)[0].value).toBe('ready');
    expect(calls).toBe(before);
    return checkpoint;
  }
  const short = await history(false);
  const long = await history(true);
  expect(short.nextTransitionIndex).toBe(long.nextTransitionIndex);
  expect(short.snapshot).toEqual(long.snapshot);
  expect(short.nextSessionId).not.toBe(long.nextSessionId);
  expect(calls).toBe(5);
});

it('rejects the previous result while a replacement is active', async () => {
  const { execution, snapshot } = await completedChild('queue');
  const stale = await execution.waitForEvent();
  const [active, start] = execution.transition(snapshot, { type: 'RESTART' });
  await execution.executeEffects(start);
  const checkpoint = roundTrip(execution.checkpoint(active));
  const [, work] = execution.transition(active, { type: 'GO' });
  await execution.executeEffects(work);
  const current = await execution.waitForEvent();
  const replay = createDurable(parent, adapter('queue'));
  const [restored] = replay.restore(checkpoint);
  expect(replay.transition(restored, stale)[0].value).toBe('working');
  const [done] = replay.transition(restored, current);
  expect(done.value).toBe('success');
  const [next] = replay.transition(done, { type: 'NEXT' });
  expect(replay.transition(next, current)[0].value).toBe('working');
});

it('distinguishes identical snapshots with different active sessions', async () => {
  const pair = createMachine({
    id: 'pair',
    version: '1',
    type: 'parallel',
    actors: { worker },
    states: {
      left: {
        initial: 'on',
        states: {
          on: {
            invoke: { id: 'x', src: 'worker', onDone: { target: 'done' } },
            on: {
              REPLACE: { target: 'on', reenter: true },
              GO: ({ children }, enq) =>
                enq.sendTo(children.x, { type: 'WORK' })
            }
          },
          done: {}
        }
      },
      right: {
        initial: 'off',
        states: {
          off: { on: { START: { target: 'on' } } },
          on: {
            invoke: { id: 'y', src: 'worker' },
            on: { STOP: { target: 'off' } }
          }
        }
      }
    }
  });
  async function history(events: string[]) {
    const live = createDurable(pair, adapter('queue'));
    let [state, effects] = live.initialTransition();
    await live.executeEffects(effects);
    for (const type of events) {
      [state, effects] = live.transition(state, { type });
      await live.executeEffects(effects);
    }
    const checkpoint = roundTrip(live.checkpoint(state));
    [, effects] = live.transition(state, { type: 'GO' });
    await live.executeEffects(effects);
    return { checkpoint, completion: await live.waitForEvent() };
  }
  const first = await history(['REPLACE', 'REPLACE', 'START', 'STOP']);
  const second = await history(['START', 'REPLACE', 'REPLACE', 'STOP']);
  expect(first.checkpoint.snapshot).toEqual(second.checkpoint.snapshot);
  expect(first.checkpoint.nextTransitionIndex).toBe(
    second.checkpoint.nextTransitionIndex
  );
  expect(first.checkpoint.nextSessionId).toBe(second.checkpoint.nextSessionId);
  for (const entry of [first, second]) {
    const replay = createDurable(pair, adapter('queue'));
    const [active] = replay.restore(entry.checkpoint);
    expect(replay.transition(active, first.completion)[0].value).toMatchObject({
      left: entry === first ? 'done' : 'on'
    });
    expect(replay.transition(active, entry.completion)[0].value).toMatchObject({
      left: 'done'
    });
    expect(
      replay.transition(active, { type: 'REPLACE' })[0].children.x!.sessionId
    ).toBe('queue:5');
  }
});

it('keeps nested sessions distinct across escaped addresses and repeated restores', async () => {
  const tree = createMachine({
    id: 'root',
    actors: { parent, worker },
    invoke: [
      { id: 'a/b', src: 'parent' },
      { id: 'a%2Fb', src: 'worker' }
    ],
    on: {
      CHANGE: ({ children }, enq) =>
        enq.sendTo(children['a/b'], { type: 'RESTART' })
    }
  });
  const live = createDurable(tree, adapter('queue:1'));
  const [initial, effects] = live.initialTransition();
  await live.executeEffects(effects);
  const [state, change] = live.transition(initial, { type: 'CHANGE' });
  await live.executeEffects(change);
  const expected =
    state.children['a/b']!.getSnapshot().children.worker!.sessionId;
  let checkpoint = roundTrip(live.checkpoint(state));
  const invalid = JSON.parse(JSON.stringify(checkpoint));
  invalid.snapshot.children['a/b'].snapshot.children.worker.address = 'wrong';
  expect(() =>
    createDurable(tree, adapter('queue:1')).restore(invalid)
  ).toThrow(/address/);
  const conflicting = {
    ...checkpoint.childSessions,
    'root/a%2Fb/worker': checkpoint.childSessions!['root/a%252Fb']
  };
  expect(() =>
    createDurable(tree, adapter('queue:1')).restore({
      ...checkpoint,
      childSessions: conflicting
    })
  ).toThrow(/childSessions/);
  for (let i = 0; i < 2; i++) {
    const replay = createDurable(tree, adapter('queue:1'));
    const [restored, start] = replay.restore(checkpoint);
    await replay.executeEffects(start);
    expect(
      restored.children['a/b']!.getSnapshot().children.worker!.sessionId
    ).toBe(expected);
    expect(restored.children['a%2Fb']!.sessionId).toBe(
      state.children['a%2Fb']!.sessionId
    );
    checkpoint = roundTrip(replay.checkpoint(restored));
  }
  expect(live.checkpoint(state, { embedChildren: false })).not.toHaveProperty(
    'childSessions'
  );
});

it.each([false, true])(
  'preserves replies in the host FIFO (stale first: %s)',
  async (stale) => {
    const a = stale ? 'a' : '1';
    const b = stale ? 'b' : '2';
    const pair = createMachine({
      id: 'pair',
      version: '1',
      type: 'parallel',
      actors: { worker },
      states: {
        left: {
          initial: stale ? 'off' : 'on',
          states: {
            off: { on: { START: { target: 'on' } } },
            on: {
              invoke: { id: a, src: 'worker' },
              on: { RX: { target: 'on', reenter: true } }
            }
          }
        },
        right: {
          initial: 'on',
          states: {
            on: {
              invoke: { id: b, src: 'worker', onDone: { target: 'done' } },
              on: {
                REPLACE: { target: 'on', reenter: true },
                GO: ({ children }, enq) =>
                  enq.sendTo(children[b], { type: 'WORK' })
              }
            },
            done: {}
          }
        }
      }
    });
    const commands = stale ? ['GO', 'START', 'REPLACE', 'GO'] : ['RX', 'GO'];
    const mailbox: AnyEventObject[] = commands.map((type) => ({ type }));
    const host = () =>
      createDurable(
        pair,
        {
          ...adapter('queue'),
          sendEvent(source, target, event) {
            if (target.address === 'pair') {
              mailbox.push(event);
              return;
            }
            return deliverEvent(source, target, event);
          },
          waitForEvent: () => mailbox.shift()!
        },
        { captureRootEvents: false }
      );
    const live = host();
    let [state, effects] = live.initialTransition();
    await live.executeEffects(effects);
    for (const type of commands) {
      const command = await live.waitForEvent();
      expect(command.type).toBe(type);
      [state, effects] = live.transition(state, command);
      await live.executeEffects(effects);
    }
    const checkpoint = roundTrip(live.checkpoint(state));
    expect(checkpoint.inbox).toEqual([]);
    expect(mailbox.map((event) => event.sessionId)).toEqual(
      stale ? ['queue:1', 'queue:3'] : ['queue:2']
    );
    const replay = host();
    let [restored, start] = replay.restore(checkpoint);
    await replay.executeEffects(start);
    expect(mailbox).toHaveLength(stale ? 2 : 1);
    if (stale) {
      [restored] = replay.transition(restored, await replay.waitForEvent());
      expect(restored.value).toMatchObject({ right: 'on' });
    }
    const reply = await replay.waitForEvent();
    const [done] = replay.transition(restored, reply);
    expect(done.value).toMatchObject({ right: 'done' });
    expect(replay.transition(done, reply)[0]).toBe(done);
    expect(
      replay.transition(done, { type: 'RX' })[0].children[a]!.sessionId
    ).toBe('queue:4');
  }
);

it('preserves a nested completed child across repeated restores', async () => {
  const tree = createMachine({
    id: 'tree',
    actors: { parent },
    invoke: { id: 'p', src: 'parent' },
    on: {
      CHANGE: ({ children }, enq) =>
        enq.sendTo(children.p, { type: 'RESTART' }),
      GO: ({ children }, enq) => enq.sendTo(children.p, { type: 'GO' })
    }
  });
  const queued: AnyEventObject[] = [];
  const host = () =>
    createDurable(
      tree,
      {
        ...adapter('queue'),
        sendEvent(source, target, event) {
          if (event.type === 'xstate.done.actor') {
            queued.push(event);
            return;
          }
          return deliverEvent(source, target, event);
        }
      },
      { captureRootEvents: false }
    );
  const live = host();
  let [state, fx] = live.initialTransition();
  await live.executeEffects(fx);
  for (const type of ['CHANGE', 'GO']) {
    [state, fx] = live.transition(state, { type });
    await live.executeEffects(fx);
  }
  expect(queued).toHaveLength(1);
  let checkpoint = roundTrip(live.checkpoint(state));
  for (let i = 0; i < 2; i++) {
    const replay = host();
    const [restored, start] = replay.restore(checkpoint);
    await replay.executeEffects(start);
    expect(queued).toHaveLength(1);
    expect(restored.children.p!.getSnapshot().children.worker!.sessionId).toBe(
      queued[0].sessionId
    );
    checkpoint = roundTrip(replay.checkpoint(restored));
  }
});

it('rebinds an inbox completion without reusing an active sibling session', async () => {
  const siblings = createMachine({
    id: 'siblings',
    actors: { worker },
    invoke: [
      { id: 'waiting', src: 'worker' },
      { id: 'finishing', src: 'worker' }
    ],
    on: {
      GO: ({ children }, enq) =>
        enq.sendTo(children.finishing, { type: 'WORK' })
    }
  });
  const live = createDurable(siblings, adapter('queue'));
  const [initial, start] = live.initialTransition();
  await live.executeEffects(start);
  const [state, work] = live.transition(initial, { type: 'GO' });
  await live.executeEffects(work);
  const checkpoint = roundTrip(live.checkpoint(state));
  const legacy = { ...checkpoint, childSessions: { 'siblings/waiting': 1 } };
  expect(() =>
    createDurable(siblings, adapter('queue')).restore({
      ...legacy,
      nextSessionId: 2
    })
  ).toThrow(/Insufficient session numbers/);
  const older = createDurable(siblings, adapter('queue'));
  const [old] = older.restore(legacy);
  expect((await older.waitForEvent()).sessionId).toBe(
    old.children.finishing!.sessionId
  );
  expect(() =>
    createDurable(siblings, adapter('queue')).restore({
      ...checkpoint,
      childSessions: { ...legacy.childSessions, 'siblings/finishing': 1 }
    })
  ).toThrow(/childSessions/);
  const replay = createDurable(siblings, adapter('queue'));
  const [restored, effects] = replay.restore(checkpoint);
  await replay.executeEffects(effects);
  const event = await replay.waitForEvent();
  expect(event.sessionId).toBe(restored.children.finishing!.sessionId);
  expect(event.sessionId).not.toBe(restored.children.waiting!.sessionId);
  expect(restored.children.waiting!.sessionId).toBe(
    state.children.waiting!.sessionId
  );
});

function withWorker(worker: AnyActorLogic) {
  return createMachine({
    id: 'parent',
    version: '1',
    actors: { worker },
    invoke: { id: 'worker', src: 'worker' }
  });
}

it.each([false, true])(
  'reserves the counter before a migration adds a job (remote: %s)',
  async (remote) => {
    const live = createDurable(parent, adapter('queue'));
    const [initial, start] = live.initialTransition();
    await live.executeEffects(start);
    const template = roundTrip(live.checkpoint(initial));
    const byAddress = roundTrip(
      live.checkpoint(initial, { embedChildren: false })
    );
    const [busy, work] = live.transition(initial, { type: 'GO' });
    await live.executeEffects(work);
    const stale = await live.waitForEvent();
    const [done] = live.transition(busy, stale);
    const saved = remote ? byAddress : roundTrip(live.checkpoint(done));
    expect(saved.childSessions).toBeUndefined();
    expect(saved.nextSessionId).toBe(2);
    const updated = createMachine({
      id: 'parent',
      version: '2',
      actors: { worker },
      initial: 'working',
      states: {
        working: {
          invoke: { id: 'worker', src: 'worker', onDone: { target: 'success' } }
        },
        success: {}
      },
      migrate: () => template.snapshot
    });
    const replay = createDurable(updated, adapter('queue'));
    const [restored] = replay.restore(saved);
    expect(restored.children.worker!.sessionId).toBe('queue:2');
    expect(replay.transition(restored, stale)[0].value).toBe('working');
    expect(replay.checkpoint(restored).nextSessionId).toBe(3);
  }
);

it('reserves the saved counter before a custom root restores a helper', () => {
  const ids: string[] = [];
  const root: AnyActorLogic = {
    getInitialSnapshot: () => ({ status: 'active' }),
    initialTransition: (_, scope) => {
      ids.push(
        parent.initialTransition(undefined, scope)[0].children.worker!
          .sessionId!
      );
      return [{ status: 'active' }, []];
    },
    transition: (s) => [s, []],
    getPersistedSnapshot: (s) => s,
    restoreSnapshot: (s, scope) => {
      ids.push(
        parent.initialTransition(undefined, scope!)[0].children.worker!
          .sessionId!
      );
      return s;
    }
  };
  const host = () => createDurable(root, adapter('queue'));
  const live = host();
  const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
  expect(saved.childSessions).toBeUndefined();
  host().restore(saved);
  expect(ids).toEqual(['queue:1', 'queue:2']);
});

function customCursor(data: object): AnyActorLogic {
  return {
    getInitialSnapshot: () => ({ status: 'active' }),
    initialTransition: () => [{ status: 'active' }, []],
    transition: (s) => [s, []],
    getPersistedSnapshot: () =>
      data as ReturnType<AnyActorLogic['getPersistedSnapshot']>,
    restoreSnapshot: (s) => ({ status: 'active', context: s })
  };
}

it.each([{ cursor: 'abc' }, { cursor: 'abc', status: 'pending' }])(
  'restores custom payload %j with a recorded session',
  (data) => {
    const host = () =>
      createDurable(withWorker(customCursor(data)), adapter('run'));
    const live = host();
    const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
    expect(
      host().restore(saved)[0].children.worker!.getSnapshot().context
    ).toEqual(data);
    expect(() => host().restore({ ...saved, childSessions: {} })).toThrow(
      /Missing checkpoint/
    );
  }
);

it.each([
  {},
  { cursor: 'abc' },
  { cursor: 'abc', status: 'pending' },
  { cursor: 'abc', status: 'bad' }
])('retires a recorded custom leaf with payload %j', (data) => {
  const branch = createMachine({
    actors: { leaf: customCursor(data), worker },
    invoke: [
      { id: 'leaf', src: 'leaf' },
      { id: 'peer', src: 'worker' }
    ]
  });
  const live = createDurable(withWorker(branch), adapter('run'));
  const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
  const machine = createMachine({
    id: 'parent',
    version: '2',
    migrate: (s) => ({ ...s, children: {} })
  });
  const host = () => createDurable(machine, adapter('run'));
  const replay = host();
  const [state] = replay.restore(saved);
  expect(state.children).toEqual({});
  expect(replay.checkpoint(state).childSessions).toBeUndefined();
  expect(replay.checkpoint(state).nextSessionId).toBe(4);

  const invalid = JSON.parse(JSON.stringify(saved));
  invalid.snapshot.children.worker.snapshot.status = 'bad';
  expect(() => host().restore(invalid)).toThrow(/Unknown address/);
  delete saved.childSessions!['parent/worker/leaf'];
  expect(() => host().restore(saved)).toThrow(
    /Missing checkpoint childSessions/
  );
});

it('uses snapshot validation for malformed counter-only checkpoints', () => {
  const host = () => createDurable(parent, adapter('run'));
  const live = host();
  const saved = JSON.parse(
    JSON.stringify(live.checkpoint(live.initialTransition()[0]))
  );
  delete saved.childSessions;
  saved.snapshot.children.worker = null;
  expect(() => host().restore(saved)).toThrow(InvalidSnapshotError);
});

it('keeps in-memory inline actor sources on pinned restore', () => {
  const inline = createMachine({
    id: 'inline',
    entry: (_, enq) => enq.spawn(worker, { id: 'child' })
  });
  const host = () => createDurable(inline, adapter('run'));
  const live = host();
  const saved = live.checkpoint(live.initialTransition()[0], {
    __unsafeAllowInlineActors: true
  });
  expect(host().restore(saved)[0].children.child!.sessionId).toBe('run:1');
});

it.each(['machine', 'arbitrary', 'parent/worker/leaf/userData'])(
  'keeps the session when migration switches logic at a retained address (%s)',
  (address) => {
    const custom = customCursor({
      status: 'active',
      value: 'data',
      children: { userData: { address, snapshot: { status: 'active' } } }
    });
    const machine = createMachine({
      actors: { worker },
      invoke: { id: 'nested', src: 'worker' }
    });
    const host = (leaf: AnyActorLogic, migrate?: (s: any) => unknown) =>
      createDurable(
        withWorker(
          createMachine({
            id: 'branch',
            version: migrate ? '2' : '1',
            actors: { leaf },
            invoke: { id: 'leaf', src: 'leaf' },
            migrate
          })
        ),
        adapter('run')
      );
    function save(leaf: AnyActorLogic) {
      const live = host(leaf);
      return roundTrip(live.checkpoint(live.initialTransition()[0]));
    }
    const toCustom = address === 'machine';
    const next = toCustom ? custom : machine;
    const saved = save(toCustom ? machine : custom);
    if (toCustom) {
      // Without a migration, the live custom actor cannot own nested sessions.
      expect(() => host(custom).restore(saved)).toThrow(/childSessions/);
    }
    const template = JSON.parse(JSON.stringify(save(next))).snapshot.children
      .worker.snapshot;
    let calls = 0;
    const replay = host(next, (s) => {
      calls++;
      return { ...s, children: template.children };
    });
    const [state] = replay.restore(saved);
    const leaf = state.children.worker!.getSnapshot().children.leaf;
    expect(leaf.sessionId).toBe('run:2');
    expect(leaf.getSnapshot().status).toBe('active');
    if (!toCustom)
      expect(leaf.getSnapshot().children.nested.sessionId).toBe('run:3');
    expect(calls).toBe(1);
    expect(replay.checkpoint(state).nextSessionId).toBe(4);
    const invalid = JSON.parse(JSON.stringify(saved));
    invalid.snapshot.children.worker.snapshot.children.bad = null;
    expect(() => host(next, () => template).restore(invalid)).toThrow(
      /childSessions/
    );
  }
);

it.each(['rename', 'add', 'reset'])(
  'allocates fresh sessions after a nested %s',
  (kind) => {
    const branch = (version: string, migrate?: (s: any) => unknown) =>
      withWorker(
        createMachine({
          id: 'branch',
          version,
          actors: { job: withWorker(worker) },
          invoke: { id: 'old', src: 'job' },
          migrate
        })
      );
    const live = createDurable(branch('1'), adapter('run'));
    const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
    const replay = createDurable(
      branch('2', (s) => {
        const { old } = s.children;
        return {
          ...s,
          children:
            kind === 'rename'
              ? { next: old }
              : kind === 'add'
                ? { old, next: { src: 'job', snapshot: old.snapshot } }
                : { old: { src: 'job' } }
        };
      }),
      adapter('run')
    );
    const [state] = replay.restore(saved);
    const path = 'parent/worker/' + (kind === 'reset' ? 'old' : 'next');
    const map = replay.checkpoint(state).childSessions!;
    expect(map[path]).toBe(4);
    expect(map[path + '/worker']).toBe(5);
    if (kind === 'add') expect(map['parent/worker/old/worker']).toBe(3);
  }
);

it.each([false, true])(
  'matches the saved tree before in-place migration (add: %s)',
  (add) => {
    const live = createDurable(withWorker(withWorker(worker)), adapter('run'));
    const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
    const original = roundTrip(saved);
    const machine = createMachine({
      id: 'parent',
      version: '2',
      actors: { worker: withWorker(worker) },
      invoke: { id: 'worker', src: 'worker' },
      migrate(s: any) {
        const children = s.children.worker.snapshot.children;
        if (add)
          children.extra = {
            ...children.worker,
            address: 'parent/worker/extra'
          };
        else delete children.worker;
        return s;
      }
    });
    const replay = createDurable(machine, adapter('run'));
    const [state] = replay.restore(saved);
    expect(saved).toEqual(original);
    expect(replay.checkpoint(state).childSessions).toEqual({
      'parent/worker': 1,
      ...(add && { 'parent/worker/worker': 2, 'parent/worker/extra': 3 })
    });
  }
);

it.each(['custom', 'machine', 'error'])(
  'passes unchanged child records to new %s logic',
  (kind) => {
    const custom = customCursor({
      status: 'active',
      children: { data: { address: 'other' } }
    });
    const host = (leaf: AnyActorLogic, migrate?: (s: any) => unknown) =>
      createDurable(
        withWorker(
          createMachine({
            id: 'branch',
            version: migrate ? '2' : '1',
            actors: { leaf },
            invoke: { id: 'leaf', src: 'leaf' },
            migrate
          })
        ),
        adapter('run')
      );
    const live = host(kind === 'custom' ? withWorker(worker) : custom);
    const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
    let calls = 0;
    const next = createMachine({
      id: 'next',
      version: '2',
      migrate:
        kind === 'error'
          ? undefined
          : () => {
              calls++;
              return {
                status: 'active',
                value: {},
                context: {},
                children: {},
                historyValue: {},
                timers: [],
                nextTimerId: 0
              };
            }
    });
    const replay = host(kind === 'custom' ? custom : next, (s) => ({ ...s }));
    const [state] = replay.restore(saved);
    const leaf = state.children.worker!.getSnapshot().children.leaf;
    expect(leaf.sessionId).toBe('run:2');
    expect(leaf.getSnapshot().status).toBe(
      kind === 'error' ? 'error' : 'active'
    );
    expect(calls).toBe(Number(kind === 'machine'));
  }
);

it('retires an in-memory inline grandchild', () => {
  const branch = createMachine({
    entry: (_, enq) => enq.spawn(worker, { id: 'inline' })
  });
  const live = createDurable(withWorker(branch), adapter('run'));
  const saved = live.checkpoint(live.initialTransition()[0], {
    __unsafeAllowInlineActors: true
  });
  const machine = createMachine({
    id: 'parent',
    version: '2',
    migrate: (s) => ({ ...s, children: {} })
  });
  const replay = createDurable(machine, adapter('run'));
  expect(replay.checkpoint(replay.restore(saved)[0]).nextSessionId).toBe(3);
});

it('discards queued and external completions when migration resets a child', async () => {
  const live = createDurable(parent, adapter('queue'));
  const [initial, start] = live.initialTransition();
  await live.executeEffects(start);
  const [busy, work] = live.transition(initial, { type: 'GO' });
  await live.executeEffects(work);
  const saved = roundTrip(live.checkpoint(busy));
  expect(saved.inbox).toHaveLength(1);
  const stale = await live.waitForEvent();
  const updated = createMachine({
    id: 'parent',
    version: '2',
    actors: { worker },
    initial: 'working',
    states: {
      working: {
        invoke: { id: 'worker', src: 'worker', onDone: { target: 'success' } }
      },
      success: {}
    },
    migrate: (s: any) => ({ ...s, children: { worker: { src: 'worker' } } })
  });
  const replay = createDurable(updated, adapter('queue'));
  const [state] = replay.restore(saved);
  expect(state.children.worker!.sessionId).toBe('queue:2');
  expect(replay.checkpoint(state).inbox).toEqual([]);
  expect(replay.transition(state, stale)[0].value).toBe('working');
});

it.each([false, true])(
  'rejects the displaced job’s completion after an occupied rename (queued: %s)',
  async (queued) => {
    const queue = (version: string, migrate?: (s: any) => unknown) =>
      createMachine({
        id: 'queue',
        version,
        actors: { worker },
        initial: 'busy',
        states: {
          busy: {
            invoke: [
              { id: 'a', src: 'worker', onDone: { target: 'ready' } },
              { id: 'b', src: 'worker' }
            ],
            on: {
              GO: ({ children }, enq) =>
                enq.sendTo(children.a, { type: 'WORK' })
            }
          },
          ready: {}
        },
        migrate
      });
    const live = createDurable(queue('1'), adapter('queue'));
    const [initial, start] = live.initialTransition();
    await live.executeEffects(start);
    const active = roundTrip(live.checkpoint(initial));
    const [busy, effects] = live.transition(initial, { type: 'GO' });
    await live.executeEffects(effects);
    const pending = roundTrip(live.checkpoint(busy));
    expect(pending.inbox).toHaveLength(1);
    const stale = await live.waitForEvent();
    expect(stale.sessionId).toBe('queue:1');

    const updated = queue('2', (s) => ({
      ...s,
      children: { a: s.children.b }
    }));
    const replay = createDurable(updated, adapter('queue'));
    const [restored, resume] = replay.restore(queued ? pending : active);
    expect(replay.checkpoint(restored).inbox).toEqual([]);
    expect(restored.children.a!.sessionId).toBe('queue:3');
    await replay.executeEffects(resume);
    const [waiting] = replay.transition(restored, stale);
    expect(waiting.value).toBe('busy');
    const [working, work] = replay.transition(waiting, { type: 'GO' });
    await replay.executeEffects(work);
    const fresh = await replay.waitForEvent();
    expect(fresh.sessionId).toBe('queue:3');
    expect(replay.transition(working, fresh)[0].value).toBe('ready');
  }
);

it('retires descendants of a displaced child while keeping an addressless sibling', () => {
  const tree = (version: string, migrate?: (s: any) => unknown) =>
    createMachine({
      id: 'tree',
      version,
      actors: { branch: withWorker(worker), worker },
      invoke: [
        { id: 'a', src: 'branch' },
        { id: 'b', src: 'branch' },
        { id: 'keep', src: 'worker' }
      ],
      migrate
    });
  const live = createDurable(tree('1'), adapter('run'));
  const cp = roundTrip(live.checkpoint(live.initialTransition()[0]));
  const updated = tree('2', (s) => ({
    ...s,
    children: {
      a: s.children.b,
      keep: { ...s.children.keep, address: undefined }
    }
  }));
  const replay = createDurable(updated, adapter('run'));
  const [state] = replay.restore(cp);
  expect(replay.checkpoint(state).childSessions).toEqual({
    'tree/a': cp.nextSessionId,
    'tree/a/worker': cp.nextSessionId! + 1,
    'tree/keep': cp.childSessions!['tree/keep']
  });
});

it('accepts a pre-migrated checkpoint only when its saved child sessions still match', async () => {
  const config = {
    id: 'queue',
    context: { count: 0 },
    actors: { worker },
    invoke: { id: 'job', src: 'worker' }
  } as const;
  const v1 = createMachine({ ...config, version: '1' });
  const v2 = createMachine({ ...config, version: '2' });
  const versions = machineVersions([v1, v2]);
  const live = createDurable(v1, adapter('run'));
  const cp = roundTrip(live.checkpoint(live.initialTransition()[0]));
  for (const remove of [false, true]) {
    const snapshot = await versions.migrateSnapshot(cp.snapshot, {
      to: '2',
      migrations: {
        '1': (s) => ({
          ...s,
          context: { count: 1 },
          children: remove ? {} : s.children
        })
      }
    });
    const replay = createDurable(v2, adapter('run'));
    if (remove) {
      expect(() => replay.restore({ ...cp, snapshot })).toThrow(
        /Unknown address in checkpoint childSessions/
      );
      expect(
        createDurable(v2, adapter('run')).restore(snapshot)[0].children
      ).toEqual({});
    } else {
      const [state] = replay.restore({ ...cp, snapshot });
      expect(state.context.count).toBe(1);
      expect(state.children.job!.sessionId).toBe('run:1');
    }
  }
});

function migratingTree(
  version: string,
  ids: string[],
  migrate?: (snapshot: any) => unknown
) {
  const branch = createMachine({
    id: 'branch',
    version,
    actors: { worker },
    invoke: ids.map((id) => ({ id, src: 'worker' as const })),
    migrate
  });
  return createMachine({
    id: 'tree',
    version: '1',
    actors: { branch, worker },
    invoke: [
      { id: 'branch', src: 'branch' },
      { id: 'sibling', src: 'worker' }
    ]
  });
}

function saveTree(ids: string[]) {
  const host = createDurable(migratingTree('1', ids), adapter('run'));
  return roundTrip(host.checkpoint(host.initialTransition()[0]));
}

it.each([true, false])(
  'reconciles an embedded migration (adding a leaf: %s)',
  (adding) => {
    const before = ['keep', ...(adding ? [] : ['old'])];
    const after = ['keep', ...(adding ? ['new'] : [])];
    const saved = saveTree(before);
    const template = JSON.parse(JSON.stringify(saveTree(after)));
    let calls = 0;
    const updated = migratingTree('2', after, (snapshot) => {
      calls++;
      return {
        ...snapshot,
        children: template.snapshot.children.branch.snapshot.children
      };
    });
    const host = () => createDurable(updated, adapter('run'));
    const replay = host();
    const [state] = replay.restore(saved);
    const next = roundTrip(replay.checkpoint(state));
    const { childSessions: map, nextSessionId: floor } = saved;
    expect(next.childSessions).toEqual({
      'tree/branch': map!['tree/branch'],
      'tree/sibling': map!['tree/sibling'],
      'tree/branch/keep': map!['tree/branch/keep'],
      ...(adding && { 'tree/branch/new': floor })
    });
    expect(next.nextSessionId).toBe(floor! + Number(adding));
    const again = host();
    expect(roundTrip(again.checkpoint(again.restore(next)[0]))).toEqual(next);
    expect(calls).toBe(1);
  }
);

it('rejects invalid saved sessions even when a branch migrates', () => {
  const saved = saveTree(['keep', 'old']);
  const updated = migratingTree('2', ['keep'], (snapshot) => ({
    ...snapshot,
    children: { keep: snapshot.children.keep }
  }));
  const restore = (input: typeof saved) =>
    createDurable(updated, adapter('run')).restore(input);
  for (const address of [
    'tree/sibling',
    'tree/branch/keep',
    'tree/branch/old'
  ]) {
    const copy = roundTrip(saved);
    delete copy.childSessions![address];
    expect(() => restore(copy)).toThrow(/childSessions/);
  }
  for (const address of [
    'tree/branch/ghost',
    'tree/branch/old/ghost',
    'tree/ghost'
  ]) {
    const copy = roundTrip(saved);
    copy.childSessions![address] = copy.nextSessionId!;
    copy.nextSessionId = copy.nextSessionId! + 1;
    expect(() => restore(copy)).toThrow(/childSessions/);
  }
  const bad = JSON.parse(JSON.stringify(saved));
  bad.snapshot.children.branch.snapshot.children.old.address = 'wrong';
  expect(() => restore(bad)).toThrow(/address/);
  const conflict = roundTrip(saved);
  conflict.childSessions!['tree/branch/old'] =
    conflict.childSessions!['tree/sibling'];
  expect(() => restore(conflict)).toThrow(/childSessions/);
});

it.each([
  [false, false],
  [false, true],
  [true, false],
  [true, true]
])(
  'keeps retired custom payloads opaque (migration fails: %s, rebound: %s)',
  (fail, rebound) => {
    for (const address of ['arbitrary', 'root/worker/leaf/userData']) {
      let calls = 0;
      let migrations = 0;
      const leaf: AnyActorLogic = {
        getInitialSnapshot: () => ({ status: 'active', context: {} }),
        initialTransition: () => [{ status: 'active', context: {} }, []],
        transition: (s) => [s, []],
        getPersistedSnapshot: () => ({
          status: 'active',
          output: undefined,
          error: undefined,
          value: 'data',
          children: { userData: { address, snapshot: { status: 'active' } } }
        }),
        restoreSnapshot: (s) => {
          calls++;
          return s;
        }
      };
      const host = (version: string) => {
        const worker = createMachine({
          id: 'worker',
          version,
          actors: {
            leaf:
              version === '2' && rebound
                ? createMachine({ id: 'replacement' })
                : leaf
          },
          invoke: version === '1' ? { id: 'leaf', src: 'leaf' } : undefined,
          migrate(snapshot) {
            migrations++;
            if (fail) throw new Error('migration failed');
            return { ...snapshot, children: {} };
          }
        });
        return createDurable(
          createMachine({
            id: 'root',
            version: '1',
            actors: { worker },
            invoke: { id: 'worker', src: 'worker' }
          }),
          adapter('run')
        );
      };
      const live = host('1');
      const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
      expect(saved.childSessions).toEqual({
        'root/worker': 1,
        'root/worker/leaf': 2
      });
      const replay = host('2');
      const [state] = replay.restore(saved);
      expect(state.status).toBe('active');
      expect(state.children.worker!.getSnapshot()).toMatchObject({
        status: fail ? 'error' : 'active',
        children: {}
      });
      expect(replay.checkpoint(state).nextSessionId).toBe(3);
      expect(migrations).toBe(1);
      expect(calls).toBe(0);
      const forged = roundTrip(saved);
      forged.nextSessionId = 4;
      forged.childSessions!['root/worker/leaf/userData'] = 3;
      expect(() => host('2').restore(forged)).toThrow(/Unknown address/);
      const missing = roundTrip(saved);
      delete missing.childSessions!['root/worker/leaf'];
      expect(() => host('2').restore(missing)).toThrow(/Missing checkpoint/);
      expect(calls).toBe(0);
    }
  }
);

it.each([false, true])(
  'reserves nested sessions when a retired machine source now names custom logic (migration fails: %s)',
  (fail) => {
    const nested = createMachine({ id: 'nested' });
    const old = createMachine({
      id: 'old',
      invoke: { id: 'a/b', src: nested }
    });
    let hooks = 0;
    let migrations = 0;
    const custom: AnyActorLogic = {
      getInitialSnapshot: () => ({ status: 'active', context: {} }),
      initialTransition: () => [{ status: 'active', context: {} }, []],
      transition: (s) => [s, []],
      getPersistedSnapshot: (s) => s,
      restoreSnapshot: (s) => {
        hooks++;
        return s;
      }
    };
    const failure = new Error('migration failed');
    const host = (version: string, leaf: AnyActorLogic) => {
      const worker = createMachine({
        id: 'worker',
        version,
        actors: { leaf },
        invoke: version === '1' ? { id: 'leaf', src: 'leaf' } : undefined,
        migrate(snapshot) {
          migrations++;
          if (fail) throw failure;
          return { ...snapshot, children: {} };
        }
      });
      return createDurable(
        createMachine({
          id: 'root',
          version: '1',
          actors: { worker, nested },
          invoke: [
            { id: 'worker', src: 'worker' },
            { id: 'sibling', src: 'nested' }
          ]
        }),
        adapter('run')
      );
    };
    const live = host('1', old);
    const saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
    const path = 'root/worker/leaf/a%2Fb';
    expect(saved.childSessions![path]).toBe(4);
    const resumed = host('2', custom);
    const [state] = resumed.restore(saved);
    const worker = state.children.worker!.getSnapshot();
    expect(state.status).toBe('active');
    expect(worker.status).toBe(fail ? 'error' : 'active');
    if (fail) expect(worker.error).toBe(failure);
    expect(worker.children).toEqual({});
    expect(resumed.checkpoint(state)).toMatchObject({ nextSessionId: 5 });
    expect(resumed.checkpoint(state).childSessions).toEqual({
      'root/worker': 1,
      'root/sibling': 2
    });
    expect(migrations).toBe(1);
    expect(hooks).toBe(0);
    for (const invalid of [
      { address: 'wrong' },
      { remote: true },
      { snapshot: null },
      { snapshot: [] },
      { src: 42 }
    ]) {
      const bad = JSON.parse(JSON.stringify(saved));
      const child =
        bad.snapshot.children.worker.snapshot.children.leaf.snapshot.children[
          'a/b'
        ];
      Object.assign(child, invalid);
      expect(() => host('2', custom).restore(bad)).toThrow(/childSessions/);
    }
    for (const bad of [null, { remote: 'yes' }, { remote: true }]) {
      const copy = JSON.parse(JSON.stringify(saved));
      copy.snapshot.children.worker.snapshot.children.leaf.snapshot.children.bad =
        bad;
      expect(() => host('2', custom).restore(copy)).toThrow(/childSessions/);
    }
    const gap = JSON.parse(JSON.stringify(saved));
    const peers =
      gap.snapshot.children.worker.snapshot.children.leaf.snapshot.children;
    const entry = peers['a/b'];
    const mid = 'root/worker/leaf/mid';
    peers.mid = {
      ...entry,
      address: mid,
      snapshot: {
        ...entry.snapshot,
        status: 'done',
        children: { deep: { ...entry, address: mid + '/deep' } }
      }
    };
    gap.childSessions[mid + '/deep'] = gap.nextSessionId++;
    expect(() => host('2', custom).restore(gap)).toThrow(/childSessions/);

    const unescaped = roundTrip(saved);
    delete unescaped.childSessions![path];
    unescaped.childSessions!['root/worker/leaf/a/b'] = 4;
    expect(() => host('2', custom).restore(unescaped)).toThrow(/childSessions/);
    expect(hooks).toBe(0);
  }
);

it('reserves pinned sessions before a custom restore hook starts a helper', async () => {
  const inner = createMachine({
    id: 'inner',
    actors: { worker },
    invoke: { id: 'helper', src: 'worker' }
  });
  const helpers: AnyActor[] = [];
  let delivered = 0;
  const custom: AnyActorLogic = {
    getInitialSnapshot: () => ({ status: 'active', context: {} }),
    initialTransition: () => [{ status: 'active', context: {} }, []],
    transition: (snapshot, event) => {
      if (event.type === 'PING') delivered++;
      return [snapshot, []];
    },
    getPersistedSnapshot: (snapshot) => snapshot,
    restoreSnapshot: (snapshot, scope) => {
      helpers.push(
        inner.initialTransition(undefined, scope!)[0].children.helper!
      );
      return snapshot;
    }
  };
  const pair = createMachine({
    id: 'pair',
    version: '1',
    actors: { custom, worker },
    invoke: [
      { id: 'owner', src: 'custom' },
      { id: 'sibling', src: 'worker' }
    ]
  });
  const host = () => createDurable(pair, adapter('run'));
  const live = host();
  let saved = roundTrip(live.checkpoint(live.initialTransition()[0]));
  for (let i = 0; i < 2; i++) {
    const replay = host();
    const [state, effects] = replay.restore(saved);
    await replay.executeEffects(effects);
    expect(helpers).toHaveLength(i + 1);
    const helper = helpers[i];
    helper.start();
    const owner = state.children.owner!;
    expect([
      owner.sessionId,
      state.children.sibling!.sessionId,
      helper.sessionId
    ]).toEqual(['run:1', 'run:2', 'run:' + (3 + i)]);
    deliverEvent(helper, { '@actor': owner.address } as unknown as AnyActor, {
      type: 'PING'
    });
    expect(delivered).toBe(i + 1);
    saved = roundTrip(replay.checkpoint(state));
    expect(saved.nextSessionId).toBe(4 + i);
  }
});

it('migrates a pinned worker once before validating its state', () => {
  const old = createMachine({
    id: 'worker',
    version: '1',
    initial: 'oldWait',
    states: { oldWait: {} }
  });
  const live = createDurable(withWorker(old), adapter('run'));
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  let calls = 0;
  const updated = createMachine({
    id: 'worker',
    version: '2',
    initial: 'newWait',
    states: { newWait: {} },
    migrate(snapshot, version) {
      calls++;
      expect(version).toBe('1');
      return { ...snapshot, value: 'newWait' };
    }
  });
  const [restored] = createDurable(withWorker(updated), adapter('run')).restore(
    checkpoint
  );
  expect(restored.children.worker!.getSnapshot()).toMatchObject({
    status: 'active',
    value: 'newWait'
  });
  expect(restored.children.worker!.sessionId).toBe('run:1');
  expect(calls).toBe(1);
});

it('upgrades legacy fields and migrates a pinned root before validation', () => {
  const live = createDurable(parent, adapter('run'));
  const [state] = live.initialTransition();
  const checkpoint = JSON.parse(JSON.stringify(live.checkpoint(state)));
  checkpoint.snapshot._nextTimerId = checkpoint.snapshot.nextTimerId;
  delete checkpoint.snapshot.nextTimerId;
  let calls = 0;
  const updated = createMachine({
    id: 'parent',
    version: '2',
    actors: { worker },
    initial: 'busy',
    states: { busy: { invoke: { id: 'worker', src: 'worker' } } },
    migrate(snapshot, version) {
      calls++;
      expect(version).toBe('1');
      expect(snapshot.nextTimerId).toBe(0);
      return { ...snapshot, value: 'busy' };
    }
  });
  const [restored] = createDurable(updated, adapter('run')).restore(checkpoint);
  expect(restored.value).toBe('busy');
  expect(restored.children.worker!.sessionId).toBe('run:1');
  expect(calls).toBe(1);
});

it('reports machine identity and version errors before state errors', () => {
  const live = createDurable(parent, adapter('run'));
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  for (const id of ['parent', 'other']) {
    const updated = createMachine({
      id,
      version: '2',
      initial: 'busy',
      states: { busy: {} }
    });
    expect(() =>
      createDurable(updated, adapter('run')).restore(checkpoint)
    ).toThrow(id === 'parent' ? /version/ : /Machine ID mismatch/);
  }
});

it('contains a child validation failure in the restored actor', () => {
  const live = createDurable(withWorker(worker), adapter('run'));
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  const changed = createMachine({
    initial: 'newWait',
    states: { newWait: {} }
  });
  const [restored] = createDurable(withWorker(changed), adapter('run')).restore(
    checkpoint
  );
  expect(restored.status).toBe('active');
  expect(restored.children.worker!.getSnapshot().status).toBe('error');
});

it('contains a failed migration once even with recorded descendants', () => {
  const live = createDurable(withWorker(parent), adapter('run'));
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  expect(checkpoint.childSessions).toHaveProperty('parent/worker/worker');
  let calls = 0;
  const failure = new Error('migration failed');
  const changed = createMachine({
    id: 'parent',
    version: '2',
    migrate() {
      calls++;
      throw failure;
    }
  });
  const [restored] = createDurable(withWorker(changed), adapter('run')).restore(
    checkpoint
  );
  expect(restored.children.worker!.getSnapshot()).toMatchObject({
    status: 'error',
    error: failure,
    children: {}
  });
  expect(calls).toBe(1);
});

it('delivers a finished async job from the host FIFO without rerunning it', async () => {
  let calls = 0;
  const job = createAsyncLogic({ id: 'job', run: async () => ++calls });
  const queue = createMachine({
    id: 'queue',
    actors: { job },
    initial: 'busy',
    states: {
      busy: { invoke: { id: 'slot', src: 'job', onDone: { target: 'ready' } } },
      ready: {}
    }
  });
  const mailbox: AnyEventObject[] = [];
  const host = () =>
    createDurable(
      queue,
      {
        ...adapter('run'),
        sendEvent(source, target, event) {
          if (target.address === 'queue') {
            mailbox.push(event);
            return;
          }
          return deliverEvent(source, target, event);
        },
        waitForEvent: () => mailbox.shift()!
      },
      { captureRootEvents: false }
    );
  const live = host();
  const [state, start] = live.initialTransition();
  await live.executeEffects(start);
  const checkpoint = roundTrip(live.checkpoint(state));
  expect(checkpoint.inbox).toEqual([]);
  expect(mailbox).toHaveLength(1);
  const resumed = host();
  const [restored, effects] = resumed.restore(checkpoint);
  await resumed.executeEffects(effects);
  expect(mailbox).toHaveLength(1);
  const reply = await resumed.waitForEvent();
  const [done] = resumed.transition(restored, reply);
  expect(done.value).toBe('ready');
  expect(resumed.transition(done, reply)[0]).toBe(done);
  expect(calls).toBe(1);
});

it('preserves the custom child session without interpreting its serialized data', () => {
  let calls = 0;
  const custom: AnyActorLogic = {
    getInitialSnapshot: () => ({ status: 'active', context: 'data' }),
    initialTransition: () => [{ status: 'active', context: 'data' }, []],
    transition: (state) => [state, []],
    getPersistedSnapshot: (state) => ({
      status: 'active',
      output: undefined,
      error: undefined,
      value: state.context,
      children: {
        userData: { address: 'arbitrary', snapshot: { status: 'active' } }
      }
    }),
    restoreSnapshot: (data) => {
      calls++;
      return {
        status: 'active',
        context: 'value' in data ? data.value : undefined
      };
    }
  };
  const machine = createMachine({
    id: 'm',
    version: '1',
    actors: { custom, parent },
    invoke: [
      { id: 'custom', src: 'custom' },
      { id: 'nested', src: 'parent' }
    ]
  });
  const host = () => createDurable(machine, adapter('run'));
  const live = host();
  const [initial] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(initial));
  const invalid = JSON.parse(JSON.stringify(checkpoint));
  invalid.snapshot.children.custom.address = 'wrong';
  expect(() => host().restore(invalid)).toThrow(/address/);
  const missing = JSON.parse(JSON.stringify(checkpoint));
  delete missing.snapshot.children.custom.snapshot;
  expect(() => host().restore(missing)).toThrow(/childSessions/);
  const nested = JSON.parse(JSON.stringify(checkpoint));
  nested.snapshot.children.nested.snapshot.children.worker.address = 'wrong';
  expect(() => host().restore(nested)).toThrow(/address/);
  expect(calls).toBe(0);
  const resumed = host();
  const [restored] = resumed.restore(checkpoint);
  expect(calls).toBe(1);
  expect(restored.children.custom!.getSnapshot()).toMatchObject({
    context: 'data'
  });
  expect(restored.children.custom!.sessionId).toBe(
    initial.children.custom!.sessionId
  );
  expect(roundTrip(resumed.checkpoint(restored))).toEqual(checkpoint);
});

it('rejects invalid child session assignments before consuming the checkpoint', () => {
  const live = createDurable(parent, adapter('queue'));
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  const replay = createDurable(parent, adapter('queue'));
  expect(() =>
    replay.restore({ ...checkpoint, nextSessionId: undefined })
  ).toThrow(/session counter/);
  for (const childSessions of [
    null,
    [],
    {},
    { wrong: 1 },
    ...[0, -1, 1.5, '1', 2].map((value) => ({ 'parent/worker': value }))
  ]) {
    expect(() =>
      replay.restore(
        roundTrip({ ...checkpoint, childSessions }) as typeof checkpoint
      )
    ).toThrow(/childSessions/);
  }
  expect(replay.restore(checkpoint)[0].value).toBe('working');
});

it('keeps the allocation floor for legacy checkpoints and pinned bare snapshots', () => {
  const live = createDurable(parent, adapter());
  const [state] = live.initialTransition();
  const checkpoint = roundTrip(live.checkpoint(state));
  for (const input of [
    checkpoint.snapshot,
    { ...checkpoint, nextSessionId: 0 }
  ]) {
    const replay = createDurable(parent, adapter('queue'));
    const [active] = replay.restore(input);
    expect(
      replay.transition(active, { type: 'RESTART' })[0].children.worker!
        .sessionId
    ).toBe('queue:2');
  }
});

it('counts restored children only once when allocating the next session', () => {
  const original = createDurable(parent, adapter('queue'));
  const [initial] = original.initialTransition();
  const [active] = original.transition(initial, { type: 'RESTART' });
  const checkpoint = roundTrip(original.checkpoint(active));
  const [expected] = original.transition(active, { type: 'RESTART' });
  const resumed = createDurable(parent, adapter('queue'));
  const [restored] = resumed.restore(checkpoint);
  const [next] = resumed.transition(restored, { type: 'RESTART' });
  expect(next.children.worker!.sessionId).toBe(
    expected.children.worker!.sessionId
  );
});

it('omits the counter without an execution ID and reads old checkpoints', () => {
  const original = createDurable(parent, adapter());
  const [initial] = original.initialTransition();
  const checkpoint = roundTrip(original.checkpoint(initial));
  expect(checkpoint).not.toHaveProperty('nextSessionId');
  expect(checkpoint).not.toHaveProperty('childSessions');
  expect(() =>
    createDurable(parent, adapter()).restore({
      ...checkpoint,
      childSessions: { bad: -1 }
    })
  ).not.toThrow();
  const resumed = createDurable(parent, adapter('queue'));
  const [restored] = resumed.restore(checkpoint);
  const [next] = resumed.transition(restored, { type: 'RESTART' });
  expect(next.children.worker!.sessionId).not.toBe(
    restored.children.worker!.sessionId
  );
});

it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])(
  'rejects invalid nextSessionId %s before restoring',
  (nextSessionId) => {
    const original = createDurable(parent, adapter('queue'));
    const [initial] = original.initialTransition();
    const checkpoint = original.checkpoint(initial);
    const resumed = createDurable(parent, adapter('queue'));
    expect(() => resumed.restore({ ...checkpoint, nextSessionId })).toThrow(
      /nextSessionId/
    );
    expect(() => resumed.restore(checkpoint)).not.toThrow();
  }
);

it('resumes raised events in order', async () => {
  const logic = createStepLogic<
    { count: number },
    unknown,
    { type: 'GO' } | { type: 'INC'; by: number }
  >({
    context: { count: 0 },
    run: ({ event, context }, enq) => {
      if (event.type === 'GO') {
        enq.raise({ type: 'INC', by: 1 });
        enq.raise({ type: 'INC', by: 10 });
      }
      if (event.type === 'INC')
        return { context: { count: context.count + event.by } };
    }
  });
  const original = createDurable(logic, adapter());
  let [snapshot, effects] = original.initialTransition();
  await original.executeEffects(effects);
  [snapshot, effects] = original.transition(snapshot, { type: 'GO' });
  await original.executeEffects(effects);
  const checkpoint = roundTrip(original.checkpoint(snapshot));
  expect(checkpoint.inbox.map(({ event }) => event)).toEqual([
    { type: 'INC', by: 1 },
    { type: 'INC', by: 10 }
  ]);

  const resumed = createDurable(logic, adapter());
  let [restored, restoreEffects] = resumed.restore(checkpoint);
  await resumed.executeEffects(restoreEffects);
  [restored] = resumed.transition(restored, await resumed.waitForEvent());
  [restored] = resumed.transition(restored, await resumed.waitForEvent());
  expect(restored.context.count).toBe(11);
  expect((await resumed.waitForEvent()).type).toBe('PING');
});

it('leaves events already taken by waitForEvent out of the checkpoint', async () => {
  const { execution, snapshot } = await completedChild();
  await execution.waitForEvent();
  expect(execution.checkpoint(snapshot).inbox).toEqual([]);
});

it('drops the completion of a child that a later transition replaced', async () => {
  const { execution, snapshot } = await completedChild();
  let [replacement, effects] = execution.transition(snapshot, {
    type: 'RESTART'
  });
  await execution.executeEffects(effects);
  expect(execution.checkpoint(replacement).inbox).toEqual([]);

  [replacement, effects] = execution.transition(replacement, { type: 'GO' });
  await execution.executeEffects(effects);
  const checkpoint = roundTrip(execution.checkpoint(replacement));
  expect(checkpoint.inbox).toHaveLength(1);

  const resumed = createDurable(parent, adapter());
  let [restored, restoreEffects] = resumed.restore(checkpoint);
  await resumed.executeEffects(restoreEffects);
  [restored] = resumed.transition(restored, await resumed.waitForEvent());
  expect(restored.value).toBe('success');
});

it('drops the completion of a child that is gone from the snapshot', async () => {
  const { execution, snapshot } = await completedChild();
  const [exited] = execution.transition(snapshot, { type: 'EXIT' });
  expect(execution.checkpoint(exited).inbox).toEqual([]);
});

it('rebinds a stored completion to the restored child session', async () => {
  const { execution, snapshot } = await completedChild();
  const checkpoint = roundTrip(execution.checkpoint(snapshot));
  checkpoint.inbox[0].event.sessionId = 'from-an-earlier-session';

  const resumed = createDurable(parent, adapter());
  const [restored, effects] = resumed.restore(checkpoint);
  await resumed.executeEffects(effects);
  const event = await resumed.waitForEvent();
  expect(event.sessionId).toBe(restored.children.worker!.sessionId);
});

it('does not store child snapshot updates; a restored child reports its snapshot on start', async () => {
  const counter = createStepLogic<{ count: number }, unknown, { type: 'INC' }>({
    context: { count: 0 },
    run: ({ context, event }) =>
      event.type === 'INC'
        ? { context: { count: context.count + 1 } }
        : undefined
  });
  const observer = createMachine({
    id: 'observer',
    actors: { counter },
    invoke: {
      id: 'counter',
      src: 'counter',
      onSnapshot: ({ event }) => ({
        context: { seen: event.snapshot.context.count }
      })
    },
    context: { seen: -1 },
    on: {
      INC: ({ children }, enq) => enq.sendTo(children.counter, { type: 'INC' })
    }
  });
  const original = createDurable(observer, adapter());
  let [snapshot, effects] = original.initialTransition();
  await original.executeEffects(effects);
  [snapshot, effects] = original.transition(snapshot, { type: 'INC' });
  await original.executeEffects(effects);
  const checkpoint = roundTrip(original.checkpoint(snapshot));
  expect(checkpoint.inbox).toEqual([]);

  const resumed = createDurable(observer, adapter());
  let [restored, restoreEffects] = resumed.restore(checkpoint);
  await resumed.executeEffects(restoreEffects);
  const event = await resumed.waitForEvent();
  expect(event.type).toBe('xstate.snapshot.actor');
  [restored] = resumed.transition(restored, event);
  expect(restored.context.seen).toBe(1);
});

it('rejects an invalid inbox', async () => {
  const { execution, snapshot } = await completedChild();
  const checkpoint = roundTrip(execution.checkpoint(snapshot));
  expect(() =>
    createDurable(parent, adapter()).restore({
      ...checkpoint,
      inbox: [{ event: {} } as any]
    })
  ).toThrow('The checkpoint inbox is invalid.');
});

it('rejects a transitionIndex that disagrees with the checkpoint', async () => {
  const { execution, snapshot } = await completedChild();
  const checkpoint = roundTrip(execution.checkpoint(snapshot));
  expect(() =>
    createDurable(parent, adapter(undefined, 5)).restore(checkpoint)
  ).toThrow(/does not match/);
  expect(() =>
    createDurable(parent, adapter(undefined, 2)).restore(checkpoint)
  ).not.toThrow();
});

it('still restores a bare persisted snapshot', async () => {
  const { snapshot } = await completedChild();
  const resumed = createDurable(parent, adapter(undefined, 2));
  const [restored] = resumed.restore(
    roundTrip(parent.getPersistedSnapshot(snapshot))
  );
  expect(restored.value).toBe('working');
  expect(resumed.nextTransitionIndex).toBe(2);
});

it('resumes a child rejection captured before the checkpoint', async () => {
  const picky = createMachine({
    schemas: { rejections: { 'not.ready': types<void>() } },
    on: { WORK: ({ reject }) => reject([{ type: 'not.ready' }]) }
  });
  const host = createMachine({
    id: 'host',
    actors: { picky },
    initial: 'working',
    states: {
      working: {
        invoke: {
          id: 'picky',
          src: 'picky',
          onRejection: { target: 'blocked' }
        },
        on: {
          GO: ({ children }, enq) =>
            enq.sendTo(children.picky, { type: 'WORK' })
        }
      },
      blocked: {}
    }
  });
  const execution = createDurable(host, adapter());
  let [snapshot, effects] = execution.initialTransition();
  await execution.executeEffects(effects);
  [snapshot, effects] = execution.transition(snapshot, { type: 'GO' });
  await execution.executeEffects(effects);
  const checkpoint = roundTrip(execution.checkpoint(snapshot));
  expect(checkpoint.inbox).toEqual([
    expect.objectContaining({
      event: expect.objectContaining({
        type: 'xstate.rejection.actor',
        actorId: 'picky'
      })
    })
  ]);
  checkpoint.inbox[0]!.event.sessionId = 'from-an-earlier-session';

  const resumed = createDurable(host, adapter());
  let [restored, restoreEffects] = resumed.restore(checkpoint);
  await resumed.executeEffects(restoreEffects);
  const event = await resumed.waitForEvent();
  expect(event.type).toBe('xstate.rejection.actor');
  [restored] = resumed.transition(restored, event);
  expect(restored.value).toBe('blocked');
});

it.each([undefined, 'pinned'])(
  'delivers a child emission that is still in the inbox (execution id: %s)',
  async (executionId) => {
    const emitter = createMachine({
      schemas: { emitted: { ready: types<{}>() } },
      on: { WORK: (_, enq) => enq.emit({ type: 'ready' }) }
    });
    const host = createMachine({
      id: 'host',
      actors: { emitter },
      initial: 'working',
      states: {
        working: {
          invoke: {
            id: 'emitter',
            src: 'emitter',
            onEmit: { ready: () => ({ target: 'ready' }) }
          },
          on: {
            GO: ({ children }, enq) =>
              enq.sendTo(children.emitter, { type: 'WORK' }),
            RESTART: { target: 'working', reenter: true }
          }
        },
        ready: {}
      }
    });
    const execution = createDurable(host, adapter(executionId));
    let [snapshot, effects] = execution.initialTransition();
    await execution.executeEffects(effects);
    [snapshot, effects] = execution.transition(snapshot, { type: 'GO' });
    await execution.executeEffects(effects);
    const checkpoint = roundTrip(execution.checkpoint(snapshot));
    expect(checkpoint.inbox).toHaveLength(1);

    const resumed = createDurable(host, adapter(executionId));
    let [restored, restoreEffects] = resumed.restore(checkpoint);
    await resumed.executeEffects(restoreEffects);
    const event = await resumed.waitForEvent();
    expect(event.type).toBe('xstate.emit.actor');
    [restored] = resumed.transition(restored, event);
    expect(restored.value).toBe('ready');

    // A replacement child does not inherit the earlier child's emission.
    [snapshot, effects] = execution.transition(snapshot, { type: 'RESTART' });
    await execution.executeEffects(effects);
    expect(execution.checkpoint(snapshot).inbox).toEqual([]);
  }
);

it('rejects checkpointing when an active enq.subscribeTo() helper exists in the snapshot system', async () => {
  const host = createMachine({
    id: 'host',
    actors: { worker },
    initial: 'working',
    states: {
      working: {
        entry: (_, enq) => {
          const ref = enq.spawn('worker', { id: 'worker' });
          enq.subscribeTo(ref, { done: () => ({ type: 'DONE' }) });
        },
        on: { NEXT: { target: 'waiting' }, DONE: { target: 'done' } }
      },
      waiting: {
        on: { DONE: { target: 'done' } }
      },
      done: {}
    }
  });
  const execution = createDurable(host, adapter());
  let [snapshot, effects] = execution.initialTransition();
  await execution.executeEffects(effects);
  expect(() => execution.checkpoint(snapshot)).toThrow(/enq\.subscribeTo\(\)/);

  // A subsequent durable transition replaces the inert owner object while keeping
  // its sessionId; checkpointing must still reject the still-active helper.
  [snapshot, effects] = execution.transition(snapshot, { type: 'NEXT' });
  await execution.executeEffects(effects);
  expect(snapshot.value).toBe('waiting');
  expect(() => execution.checkpoint(snapshot)).toThrow(/enq\.subscribeTo\(\)/);
});
