import {
  createActor,
  createAsyncLogic,
  createMachine,
  SimulatedClock,
  TimeoutError,
  initialTransition,
  machineFromJSON
} from '../src/index.ts';
import { parseDurationToMilliseconds } from '../src/delay.ts';

it.each(['s', '.s', ' S ', ' .S '])(
  'rejects a seconds duration without digits: %s',
  (duration) => {
    expect(parseDurationToMilliseconds(duration)).toBeUndefined();

    expect(() =>
      initialTransition(
        createMachine({
          initial: 'waiting',
          states: {
            waiting: { after: { [duration]: { target: 'done' } } },
            done: {}
          }
        })
      )
    ).toThrow();
  }
);

it.each([
  ['0s', 0],
  ['.0s', 0],
  ['0.s', 0],
  ['5s', 5000],
  ['1.5s', 1500],
  ['.5s', 500],
  ['1.s', 1000],
  [' 1.025S ', 1025],
  ['250ms', 250],
  ['PT1M30S', 90000]
] as const)('preserves a numeric duration: %s', (duration, expected) => {
  expect(parseDurationToMilliseconds(duration)).toBe(expected);
});

it.each([
  ['1h10m10s', 4210000],
  ['60m', 3600000],
  ['1h05m', 3900000],
  ['0.0005h', 1800],
  ['0.5h', 1800000],
  ['1m0.5s', 60500],
  ['2s0.5ms', 2000.5],
  ['PT1H10M10S', 4210000]
] as const)('schedules an after transition with %s', (delay, milliseconds) => {
  const clock = new SimulatedClock();
  const actor = createActor(
    createMachine({
      initial: 'waiting',
      states: {
        waiting: { after: { [delay]: { target: 'done' } } },
        done: { type: 'final' }
      }
    }),
    { clock }
  ).start();

  clock.increment(milliseconds - 1);
  expect(actor.getSnapshot().value).toBe('waiting');
  clock.increment(1);
  expect(actor.getSnapshot().value).toBe('done');
});

it.each(['1h10m10s', '0.5h', 'PT1H10M10S'])(
  'uses a configured delay before parsing %s',
  (delay) => {
    const [, effects] = initialTransition(
      createMachine({
        delays: { [delay]: 0 },
        initial: 'waiting',
        states: {
          waiting: { after: { [delay]: { target: 'done' } } },
          done: {}
        }
      })
    );

    expect(effects).toHaveLength(1);
    expect(effects[0]).toMatchObject({ type: '@xstate.raise', delay: 0 });
  }
);

it.each([
  '10s1m',
  '1m2m',
  '1.5h10m',
  '1h 10m',
  '1h10mx',
  ' 5m ',
  '5M',
  '0.5hr',
  '1e3m',
  '-1m',
  `${'9'.repeat(309)}h`
])('rejects invalid shorthand: %s', (delay) => {
  expect(parseDurationToMilliseconds(delay)).toBeUndefined();
});

it('preserves a configured delay whose name has no digits', () => {
  const [snapshot, effects] = initialTransition(
    createMachine({
      delays: { s: 250 },
      initial: 'waiting',
      states: {
        waiting: { after: { s: { target: 'done' } } },
        done: {}
      }
    })
  );

  expect(snapshot.status).toBe('active');
  expect(effects).toHaveLength(1);
  expect(effects[0]).toMatchObject({ type: '@xstate.raise', delay: 250 });
});

it.each(['s', '.s', 'namedDelay'])(
  'loads a configured zero delay from JSON: %s',
  (delay) => {
    for (const inline of [false, true]) {
      const [snapshot, effects] = initialTransition(
        machineFromJSON(
          {
            ...(inline ? { delays: { [delay]: 0 } } : {}),
            initial: 'waiting',
            states: {
              waiting: { after: { [delay]: { target: 'done' } } },
              done: {}
            }
          },
          inline ? {} : { delays: { [delay]: 0 } }
        )
      );

      expect(snapshot.status).toBe('active');
      expect(effects).toHaveLength(1);
      expect(effects[0]).toMatchObject({ type: '@xstate.raise', delay: 0 });
    }
  }
);

it.each(['s', '.s', 'invalid'])(
  'rejects an unparseable async timeout without starting work: %s',
  (timeout) => {
    let runs = 0;
    const actor = createActor(
      createAsyncLogic({
        timeout,
        run: () => {
          runs++;
          return new Promise<never>(() => {});
        }
      })
    );
    actor.subscribe({ error: () => {} });
    actor.start();

    expect(actor.getSnapshot().status).toBe('error');
    expect(runs).toBe(0);
    actor.stop();
  }
);

it('keeps omitted and valid async timeouts distinct', () => {
  for (const timeout of [undefined, '0s', '.5s', '0m0.5s', 'PT0.5S']) {
    const clock = new SimulatedClock();
    const actor = createActor(
      createAsyncLogic({ timeout, run: () => new Promise<never>(() => {}) }),
      { clock }
    );
    actor.subscribe({ error: () => {} });
    actor.start();
    clock.increment(500);

    const snapshot = actor.getSnapshot();
    expect(snapshot.status).toBe(timeout === undefined ? 'active' : 'error');
    if (timeout !== undefined) {
      expect(snapshot.error).toBeInstanceOf(TimeoutError);
    }
    actor.stop();
  }
});

it('preserves saved delay values and accepts shorthand after keys in JSON', () => {
  const [, effects] = initialTransition(
    machineFromJSON({
      delays: { saved: '5m' },
      initial: 'waiting',
      states: {
        waiting: {
          after: { saved: { target: 'done' }, '5m': { target: 'done' } }
        },
        done: {}
      }
    })
  );

  expect(effects).toMatchObject([
    { type: '@xstate.raise', delay: 5 },
    { type: '@xstate.raise', delay: 300000 }
  ]);
});

it('still rejects an empty JSON delay descriptor', () => {
  expect(() =>
    machineFromJSON({
      delays: { namedDelay: '' },
      initial: 'waiting',
      states: {
        waiting: { after: { namedDelay: { target: 'done' } } },
        done: {}
      }
    })
  ).toThrow();
});

it('rejects an overflowing saved ISO delay in JSON', () => {
  const overflowingDelay = `PT${'9'.repeat(309)}S`;

  expect(parseDurationToMilliseconds(overflowingDelay)).toBeUndefined();
  expect(() =>
    initialTransition(
      machineFromJSON({
        delays: { saved: overflowingDelay },
        initial: 'waiting',
        states: {
          waiting: { after: { saved: { target: 'done' } } },
          done: {}
        }
      })
    )
  ).toThrow(/Invalid delay/);
});

it.each([
  ['1.001s', 1001],
  ['PT1.001S', 1001],
  ['0m1.001s', 1001],
  ['1.2345s', 1234.5],
  ['0.0005s', 0.5],
  ['1.025m', 61500],
  ['PT1.025M', 61500],
  ['1.08h', 3888000],
  ['PT1.08H', 3888000]
] as const)('converts the fraction of %s exactly', (duration, expected) => {
  expect(parseDurationToMilliseconds(duration)).toBe(expected);

  const [, effects] = initialTransition(
    createMachine({
      initial: 'waiting',
      states: {
        waiting: { after: { [duration]: { target: 'done' } } },
        done: {}
      }
    })
  );

  expect(effects[0]).toMatchObject({ type: '@xstate.raise', delay: expected });
});

it.each([
  ['PT1.', 'S', 1111.111111111111],
  ['0m1.', 's', 1111.111111111111],
  ['P1.', 'W', 672000000]
] as const)(
  'scales a fraction of 306 digits exactly: %s<306 digits>%s',
  (prefix, suffix, expected) => {
    expect(
      parseDurationToMilliseconds(`${prefix}${'1'.repeat(306)}${suffix}`)
    ).toBe(expected);
  }
);

it.each([
  [`PT1.${'0'.repeat(306)}S`, 1000],
  [`PT0.${'0'.repeat(20)}S`, 0],
  ['PT0.2630000000000000H', 946800],
  ['PT0.50000000000000000000S', 500],
  ['0m1.0250000000000000000s', 1025]
] as const)(
  'ignores the trailing zeros of a fraction: %s',
  (duration, expected) => {
    expect(parseDurationToMilliseconds(duration)).toBe(expected);
  }
);

it('keeps a fraction smaller than a millisecond', () => {
  expect(parseDurationToMilliseconds(`PT0.${'0'.repeat(308)}1S`)).toBe(1e-306);
});

it('parses a long fraction without BigInt', () => {
  const bigInt = vi.spyOn(globalThis, 'BigInt').mockImplementation(() => {
    throw new Error('BigInt must not parse duration fractions');
  });

  try {
    expect(parseDurationToMilliseconds(`PT0.${'1'.repeat(1_000_000)}S`)).toBe(
      111.11111111111111
    );
    expect(bigInt).not.toHaveBeenCalled();
  } finally {
    bigInt.mockRestore();
  }
});

it.each([
  ['PT0.263H', 'PT0.2630000000000000H', 946800],
  ['1.313h', '1.313000000000000h', 4726800],
  ['PT0.5S', 'PT0.50000000000000000000S', 500],
  ['0m1.025s', '0m1.0250000000000000000s', 1025]
] as const)('schedules %s and %s alike', (plain, padded, expected) => {
  for (const duration of [plain, padded]) {
    expect(parseDurationToMilliseconds(duration)).toBe(expected);

    const clock = new SimulatedClock();
    const actor = createActor(
      createMachine({
        initial: 'waiting',
        states: {
          waiting: { after: { [duration]: { target: 'done' } } },
          done: { type: 'final' }
        }
      }),
      { clock }
    ).start();

    clock.increment(expected - 1);
    expect(actor.getSnapshot().value).toBe('waiting');
    clock.increment(1);
    expect(actor.getSnapshot().value).toBe('done');
    actor.stop();
  }
});

it.each([
  ['PT0.9999999999999999S', 999.9999999999999],
  ['0m0.9999999999999999s', 999.9999999999999],
  ['P0.64209774988W', 388340719.127424],
  ['PT0.70242565125M', 42145.539075]
] as const)('rounds the fraction of %s only once', (duration, expected) => {
  expect(parseDurationToMilliseconds(duration)).toBe(expected);
});
