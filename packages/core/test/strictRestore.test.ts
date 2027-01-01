import { describe, expect, it, vi } from 'vitest';
import {
  createActor,
  createCallbackLogic,
  createMachine,
  InvalidSnapshotError,
  SimulatedClock,
  type AnyActorLogic,
  type AnyStateMachine
} from '../src/index.ts';
import { restoreActor, snapshotSchema } from '../src/persist/index.ts';
import {
  createDurable,
  type DurableExecutionAdapter
} from '../src/durable/index.ts';

function adapter(
  overrides: Partial<DurableExecutionAdapter<AnyActorLogic>> = {}
) {
  return {
    executeAction: vi.fn(),
    enqueueRootEvent: vi.fn(),
    waitForEvent: vi.fn(() => ({ type: 'CONTINUE' })),
    ...overrides
  };
}

const order = createMachine({
  id: 'order',
  type: 'parallel',
  states: {
    pay: {
      initial: 'open',
      states: { open: { on: { PAY: { target: 'paid' } } }, paid: {} }
    },
    ship: {
      initial: 'waiting',
      states: { waiting: { on: { SHIP: { target: 'sent' } } }, sent: {} }
    }
  }
});

const checkout = createMachine({
  id: 'checkout',
  initial: 'placing',
  states: {
    placing: {
      type: 'parallel',
      states: {
        pay: {
          initial: 'open',
          states: {
            open: { on: { PAY: { target: 'paid' } } },
            paid: { after: { 1000: { target: 'settled' } } },
            settled: {}
          }
        },
        ship: {
          initial: 'waiting',
          states: { waiting: { on: { SHIP: { target: 'sent' } } }, sent: {} }
        }
      }
    }
  }
});

const shop = createMachine({
  id: 'shop',
  actors: { order },
  invoke: { id: 'order', src: 'order' },
  on: {
    PAY: ({ children }, enq) => {
      enq.sendTo(children.order, { type: 'PAY' });
    }
  }
});

function saved(
  machine: AnyStateMachine,
  events: string[] = [],
  options?: { embedChildren?: boolean }
): any {
  const actor = createActor(machine, { clock: new SimulatedClock() }).start();
  for (const type of events) actor.send({ type });
  const persisted = JSON.parse(
    JSON.stringify(actor.getPersistedSnapshot(options))
  );
  actor.stop();
  return persisted;
}

function without(snapshot: any, path: string): any {
  const copy = structuredClone(snapshot);
  const keys = path.split('.');
  const last = keys.pop()!;
  let target = copy;
  for (const key of keys) target = target[key];
  delete target[last];
  return copy;
}

const ways: Record<
  string,
  (machine: AnyStateMachine, snapshot: unknown) => Promise<string | undefined>
> = {
  restoreActor: async (machine, snapshot) => {
    const restored = restoreActor(machine, snapshot as any, { strict: true });
    const { status, error } = restored.getSnapshot();
    if (status !== 'error' || !(error instanceof InvalidSnapshotError)) {
      return undefined;
    }
    return error.message;
  },
  snapshotSchema: async (machine, snapshot) => {
    const result = await snapshotSchema(machine, { strict: true })[
      '~standard'
    ].validate(snapshot);
    return result.issues?.[0]?.message;
  },
  'durable restore': async (machine, snapshot) => {
    try {
      createDurable(machine, adapter()).restore(snapshot as any, {
        strict: true
      });
      return undefined;
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidSnapshotError);
      return (error as Error).message;
    }
  },
  'durable restore of a checkpoint': async (machine, snapshot) => {
    try {
      const source = createDurable(machine, {
        ...adapter(),
        executionId: 'run'
      });
      const [state] = source.restore({ children: {}, ...(snapshot as any) });
      const checkpoint = {
        ...JSON.parse(JSON.stringify(source.checkpoint(state))),
        snapshot
      };
      createDurable(machine, { ...adapter(), executionId: 'run' }).restore(
        checkpoint,
        { strict: true }
      );
      return undefined;
    } catch (error) {
      expect(error).toBeInstanceOf(InvalidSnapshotError);
      return (error as Error).message;
    }
  }
};

const incomplete: Array<
  [name: string, machine: AnyStateMachine, snapshot: () => unknown, string[]]
> = [
  [
    'a region at the top',
    order,
    () => without(saved(order, ['PAY']), 'value.pay'),
    ['value.pay']
  ],
  [
    'a nested region',
    checkout,
    () => without(saved(checkout, ['PAY']), 'value.placing.pay'),
    ['value.placing.pay']
  ],
  [
    'a region inside a saved child',
    shop,
    () => without(saved(shop, ['PAY']), 'children.order.snapshot.value.pay'),
    ['children.order.snapshot.value.pay']
  ],
  [
    'a short form of a parallel state',
    checkout,
    () => ({ ...saved(checkout), value: { placing: {} } }),
    ['value.placing.pay', 'value.placing.ship']
  ],
  [
    'a short form of a compound state',
    checkout,
    () => ({ ...saved(checkout), value: { placing: { pay: {}, ship: {} } } }),
    ['value.placing.pay', 'value.placing.ship']
  ],
  [
    'a compound state named without its child',
    checkout,
    () => ({ ...saved(checkout), value: 'placing' }),
    ['value.placing.pay', 'value.placing.ship']
  ],
  [
    'the snapshot of an embedded child',
    shop,
    () => without(saved(shop), 'children.order.snapshot'),
    ['children.order.snapshot']
  ],
  ...(
    [
      'timers',
      'children',
      'historyValue',
      'context',
      'nextTimerId',
      'status'
    ] as const
  ).map(
    (field) =>
      [
        `the field '${field}'`,
        checkout,
        () => without(saved(checkout, ['PAY']), field),
        [field]
      ] as [string, AnyStateMachine, () => unknown, string[]]
  ),
  [
    "the field 'timers' of a saved child",
    shop,
    () => without(saved(shop), 'children.order.snapshot.timers'),
    ['children.order.snapshot.timers']
  ],
  [
    'an unusable history record',
    checkout,
    () => ({ ...saved(checkout), historyValue: null }),
    ['historyValue']
  ],
  [
    'an unusable history record of a saved child',
    shop,
    () => {
      const persisted = saved(shop);
      persisted.children.order.snapshot.historyValue = null;
      return persisted;
    },
    ['children.order.snapshot.historyValue']
  ]
];

describe('strict restoration', () => {
  for (const [way, attempt] of Object.entries(ways)) {
    describe(way, () => {
      it.each(incomplete)(
        'refuses a snapshot without %s',
        async (_, machine, snapshot, paths) => {
          const message = await attempt(machine, snapshot());
          expect(message).toBe(
            `Persisted snapshot for machine '${machine.id}' is missing ${paths.map((path) => `'${path}'`).join(', ')}.`
          );
        }
      );
    });
  }

  it('keeps accepting incomplete snapshots without the option', async () => {
    const snapshot = without(saved(order, ['PAY']), 'value.pay');
    const restored = restoreActor(order, snapshot).start();
    expect(restored.getSnapshot().value).toEqual({
      pay: 'open',
      ship: 'waiting'
    });
    const schema = snapshotSchema(order);
    expect(schema).not.toBe(snapshotSchema(order, { strict: true }));
    expect((await schema['~standard'].validate(snapshot)).issues).toBe(
      undefined
    );
    expect(() =>
      createDurable(order, adapter()).restore(snapshot)
    ).not.toThrow();
  });

  it('starts no child, sets no timer and runs no effect when it refuses', () => {
    const start = vi.fn();
    const entry = vi.fn();
    const worker = createCallbackLogic(start);
    const store = createMachine({
      id: 'store',
      actors: { worker, order },
      entry: (_, enq) => enq(entry),
      invoke: [
        { id: 'worker', src: 'worker', registryKey: 'worker' },
        { id: 'order', src: 'order' }
      ],
      after: { 100: () => ({}) }
    });
    const snapshot = without(saved(store), 'children.order.snapshot.value.pay');
    expect(Object.keys(snapshot.children)).toEqual(['worker', 'order']);
    expect(snapshot.timers).toHaveLength(1);
    start.mockClear();
    entry.mockClear();

    const clock = new SimulatedClock();
    const schedule = vi.spyOn(clock, 'setTimeout');
    const restored = restoreActor(store, snapshot, { clock, strict: true });
    const error = vi.fn();
    restored.subscribe({ error });
    restored.start();
    clock.increment(1000);

    expect(error).toHaveBeenCalledExactlyOnceWith(
      expect.any(InvalidSnapshotError)
    );
    expect(restored.getSnapshot().children).toEqual({});
    expect(restored.system.get('worker')).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    expect(schedule).not.toHaveBeenCalled();
    expect(entry).not.toHaveBeenCalled();

    const host = adapter();
    expect(() =>
      createDurable(store, host).restore(snapshot, { strict: true })
    ).toThrow(InvalidSnapshotError);
    expect(start).not.toHaveBeenCalled();
    expect(entry).not.toHaveBeenCalled();
    expect(host.executeAction).not.toHaveBeenCalled();
  });

  it('checks a migrated snapshot after the migration, once', () => {
    const previous = createMachine({
      id: 'migrating',
      version: '1',
      type: 'parallel',
      states: { pay: {}, ship: {} }
    });
    const snapshot = saved(previous);
    const migrate = vi.fn((persisted: any) => ({
      ...persisted,
      value: { pay: {} }
    }));
    const current = createMachine({
      id: 'migrating',
      version: '2',
      type: 'parallel',
      states: { pay: {}, ship: {} },
      migrate
    });
    const restored = restoreActor(current, snapshot, { strict: true });
    expect(migrate).toHaveBeenCalledOnce();
    expect(restored.getSnapshot().error).toEqual(
      new InvalidSnapshotError(
        "Persisted snapshot for machine 'migrating' is missing 'value.ship'."
      )
    );
  });
});

const board = createMachine({
  id: 'board',
  initial: 'active',
  states: {
    active: {
      type: 'parallel',
      states: {
        left: {
          initial: 'a',
          states: { a: { on: { LEFT: { target: 'b' } } }, b: {} }
        },
        right: { initial: 'a', states: { a: {} } },
        hist: { type: 'history', history: 'deep', target: 'left' }
      },
      on: { AWAY: { target: 'away' } }
    },
    away: { on: { BACK: { target: 'active.hist' } } }
  }
});

const desk = createMachine({
  id: 'desk',
  actors: { order },
  context: { count: 1 },
  on: {
    OPEN: ({ context }, enq) => {
      enq.spawn('order', { id: 'second' });
      return { context: { count: context.count + 1 } };
    }
  }
});

function expectSameAsLenient(
  machine: AnyStateMachine,
  snapshot: any,
  steps: Array<string | number> = []
) {
  const lenientClock = new SimulatedClock();
  const strictClock = new SimulatedClock();
  const lenient = restoreActor(machine, snapshot, { clock: lenientClock });
  const strict = restoreActor(machine, snapshot, {
    clock: strictClock,
    strict: true
  });
  const errors = vi.fn();
  lenient.subscribe({ error: errors });
  strict.subscribe({ error: errors });
  expect(strict.getSnapshot().error).toBe(lenient.getSnapshot().error);
  expect(strict.getSnapshot().status).toBe(lenient.getSnapshot().status);
  lenient.start();
  strict.start();
  expect(strict.getPersistedSnapshot()).toEqual(lenient.getPersistedSnapshot());
  for (const step of steps) {
    if (typeof step === 'number') {
      lenientClock.increment(step);
      strictClock.increment(step);
    } else {
      lenient.send({ type: step });
      strict.send({ type: step });
    }
    expect(strict.getSnapshot().value).toEqual(lenient.getSnapshot().value);
    expect(strict.getPersistedSnapshot()).toEqual(
      lenient.getPersistedSnapshot()
    );
  }
  const result = strict.getSnapshot();
  lenient.stop();
  strict.stop();
  return result;
}

const genuine: Array<
  [
    name: string,
    machine: AnyStateMachine,
    snapshot: () => any,
    steps: Array<string | number>,
    expected: unknown
  ]
> = [
  [
    'parallel and nested states with a timer',
    checkout,
    () => saved(checkout, ['PAY']),
    [999, 1, 'SHIP'],
    { placing: { pay: 'settled', ship: 'sent' } }
  ],
  [
    'a parallel root',
    order,
    () => saved(order, ['PAY']),
    ['SHIP'],
    { pay: 'paid', ship: 'sent' }
  ],
  [
    'history',
    createMachine({
      id: 'editor',
      initial: 'editing',
      states: {
        editing: {
          initial: 'text',
          states: {
            text: { on: { NEXT: { target: 'image' } } },
            image: {},
            back: { id: 'back', type: 'history', target: 'text' }
          },
          on: { PREVIEW: { target: 'preview' } }
        },
        preview: { on: { EDIT: { target: '#back' } } }
      }
    }),
    () => undefined,
    ['EDIT'],
    { editing: 'image' }
  ],
  [
    'history inside a parallel state',
    board,
    () => saved(board, ['LEFT']),
    ['AWAY', 'BACK'],
    { active: { left: 'b', right: 'a' } }
  ],
  [
    'a join',
    createMachine({
      id: 'fulfilment',
      initial: 'working',
      states: {
        working: {
          type: 'parallel',
          states: {
            pay: {
              initial: 'open',
              states: { open: { on: { PAY: { target: '#ready' } } } }
            },
            ship: {
              initial: 'waiting',
              states: { waiting: { on: { SHIP: { target: '#ready' } } } }
            }
          }
        },
        ready: { id: 'ready', type: 'join', target: 'done' },
        done: { type: 'final' }
      }
    }),
    () => undefined,
    ['SHIP'],
    'done'
  ],
  ['an embedded child', shop, () => saved(shop, ['PAY']), ['PAY'], {}],
  [
    'a callback child',
    createMachine({
      id: 'listener',
      actors: { worker: createCallbackLogic(() => {}) },
      invoke: { id: 'worker', src: 'worker' }
    }),
    () => undefined,
    [],
    {}
  ],
  [
    'a child by address',
    shop,
    () => saved(shop, [], { embedChildren: false }),
    [],
    {}
  ],
  ['a spawned child with context', desk, () => undefined, [], {}],
  [
    'a finished actor',
    createMachine({
      id: 'task',
      initial: 'running',
      states: {
        running: { on: { FINISH: { target: 'finished' } } },
        finished: { type: 'final' }
      }
    }),
    () => undefined,
    [],
    'finished'
  ]
];

const drives: Record<string, string[]> = {
  history: ['NEXT', 'PREVIEW'],
  'a join': ['PAY'],
  'a spawned child with context': ['OPEN'],
  'a finished actor': ['FINISH']
};

describe('strict restoration of genuine snapshots', () => {
  it.each(genuine)(
    'accepts %s and goes on as without the option',
    async (name, machine, snapshot, steps, expected) => {
      const persisted = snapshot() ?? saved(machine, drives[name]);
      for (const [way, attempt] of Object.entries(ways)) {
        expect([way, await attempt(machine, persisted)]).toEqual([
          way,
          undefined
        ]);
      }
      expect(expectSameAsLenient(machine, persisted, steps).value).toEqual(
        expected
      );
    }
  );

  it('accepts a failed actor', async () => {
    const machine = createMachine({
      id: 'failing',
      on: {
        FAIL: () => {
          throw new Error('failed');
        }
      }
    });
    const actor = createActor(machine);
    actor.subscribe({ error: () => {} });
    actor.start();
    actor.send({ type: 'FAIL' });
    const persisted = JSON.parse(JSON.stringify(actor.getPersistedSnapshot()));
    expect(persisted.status).toBe('error');
    for (const attempt of Object.values(ways)) {
      expect(await attempt(machine, persisted)).toBe(undefined);
    }
    expect(expectSameAsLenient(machine, persisted).status).toBe('error');
  });

  it('accepts a migrated snapshot', async () => {
    const previous = createMachine({
      id: 'migrating',
      version: '1',
      initial: 'draft',
      states: { draft: { on: { SEND: { target: 'sent' } } }, sent: {} }
    });
    const persisted = saved(previous, ['SEND']);
    const current = createMachine({
      id: 'migrating',
      version: '2',
      initial: 'draft',
      states: {
        draft: {},
        delivered: { on: { READ: { target: 'read' } } },
        read: {}
      },
      migrate: (snapshot: any) => ({ ...snapshot, value: 'delivered' })
    });
    const restored = restoreActor(current, persisted, { strict: true });
    expect(restored.getSnapshot().status).toBe('active');
    expect(expectSameAsLenient(current, persisted, ['READ']).value).toBe(
      'read'
    );
    expect(() =>
      createDurable(current, adapter()).restore(persisted, { strict: true })
    ).not.toThrow();
  });

  it('accepts a live snapshot', () => {
    const actor = createActor(shop).start();
    actor.send({ type: 'PAY' });
    const restored = restoreActor(shop, actor.getSnapshot(), {
      strict: true
    });
    expect(restored.getSnapshot().status).toBe('active');
    actor.stop();
  });
});

describe('strict restoration edge cases', () => {
  it('reads the earlier name of the timer counter', async () => {
    const { nextTimerId, ...persisted } = saved(checkout);
    const legacy = { ...persisted, _nextTimerId: nextTimerId };
    for (const attempt of Object.values(ways)) {
      expect(await attempt(checkout, legacy)).toBe(undefined);
    }
  });

  it('reports an unknown state as before', async () => {
    const persisted = {
      ...saved(checkout),
      value: { placing: { pay: 'lost', ship: 'waiting' } }
    };
    for (const attempt of Object.values(ways)) {
      expect(await attempt(checkout, persisted)).toBe(
        "Persisted snapshot references state 'placing.pay.lost' which does not exist on machine 'checkout'."
      );
    }
  });

  it('reports a migration that returns no object as before', () => {
    const previous = createMachine({ id: 'migrating', version: '1' });
    const current = createMachine({
      id: 'migrating',
      version: '2',
      migrate: () => null as any
    });
    const restored = restoreActor(current, saved(previous), { strict: true });
    expect(restored.getSnapshot().error).toEqual(
      new InvalidSnapshotError(
        "Persisted snapshot for machine 'migrating' must be an object."
      )
    );
  });

  it('leaves a child saved with another version to its migration', async () => {
    const oldOrder = createMachine({
      id: 'order',
      version: '1',
      type: 'parallel',
      states: { pay: {} }
    });
    const newOrder = createMachine({
      id: 'order',
      version: '2',
      type: 'parallel',
      states: { pay: {}, ship: {} },
      migrate: (snapshot: any) => ({ ...snapshot, value: { pay: {} } })
    });
    const parent = (logic: AnyStateMachine) =>
      createMachine({
        id: 'parent',
        actors: { order: logic },
        invoke: { id: 'order', src: 'order' }
      });
    const persisted = saved(parent(oldOrder));
    expect(await ways.snapshotSchema(parent(newOrder), persisted)).toBe(
      undefined
    );
    expect(await ways.restoreActor(parent(newOrder), persisted)).toBe(
      "Persisted snapshot for machine 'parent' is missing 'children.order.snapshot.value.ship'."
    );
  });

  it('accepts in the strict schema an older version that its migration completes', async () => {
    const previous = createMachine({
      id: 'migrating',
      version: '1',
      type: 'parallel',
      states: { pay: {} }
    });
    const current = createMachine({
      id: 'migrating',
      version: '2',
      type: 'parallel',
      states: { pay: {}, ship: {} },
      migrate: (snapshot: any) => ({
        ...snapshot,
        value: { pay: {}, ship: {} }
      })
    });
    const persisted = saved(previous);
    for (const [way, attempt] of Object.entries(ways)) {
      expect([way, await attempt(current, persisted)]).toEqual([
        way,
        undefined
      ]);
    }
  });
});

describe('strict restoration of a checkpoint with saved child sessions', () => {
  const site = createMachine({
    id: 'site',
    actors: { shop },
    invoke: { id: 'shop', src: 'shop' }
  });

  it.each([
    'children.shop.snapshot.children',
    'children.shop.snapshot.children.order.snapshot',
    'children.shop.snapshot.children.order.snapshot.timers'
  ])('names the missing %s', (path) => {
    const source = createDurable(site, { ...adapter(), executionId: 'run' });
    const [state] = source.initialTransition(undefined as never);
    const checkpoint = JSON.parse(JSON.stringify(source.checkpoint(state)));
    expect(Object.keys(checkpoint.childSessions)).toHaveLength(2);
    const restore = (snapshot: unknown) =>
      createDurable(site, { ...adapter(), executionId: 'run' }).restore(
        { ...checkpoint, snapshot },
        { strict: true }
      );
    expect(() => restore(checkpoint.snapshot)).not.toThrow();
    expect(() => restore(without(checkpoint.snapshot, path))).toThrow(
      new InvalidSnapshotError(
        `Persisted snapshot for machine 'site' is missing '${path}'.`
      )
    );
  });
});

describe('strict restoration of a legacy top-level version', () => {
  const legacy = createMachine({
    id: 'legacy',
    version: '1',
    type: 'parallel',
    states: { pay: {}, ship: {} }
  });
  const holder = createMachine({
    id: 'holder',
    version: '1',
    actors: { legacy },
    invoke: { id: 'legacy', src: 'legacy' }
  });
  const withLegacyVersion = (snapshot: any) => ({
    ...snapshot,
    machine: { id: snapshot.machine.id },
    version: snapshot.machine.version
  });

  for (const [way, attempt] of Object.entries(ways)) {
    it(`refuses a missing region at the root through ${way}`, async () => {
      const persisted = withLegacyVersion(without(saved(legacy), 'value.pay'));
      expect(await attempt(legacy, persisted)).toBe(
        "Persisted snapshot for machine 'legacy' is missing 'value.pay'."
      );
    });

    it(`refuses a missing region in a child through ${way}`, async () => {
      const persisted = withLegacyVersion(
        without(saved(holder), 'children.legacy.snapshot.value.pay')
      );
      persisted.children.legacy.snapshot = withLegacyVersion(
        persisted.children.legacy.snapshot
      );
      expect(await attempt(holder, persisted)).toBe(
        "Persisted snapshot for machine 'holder' is missing 'children.legacy.snapshot.value.pay'."
      );
    });
  }
});
