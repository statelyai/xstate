import * as fc from 'fast-check';
import {
  createMachine,
  types,
  type EventFrom,
  type SnapshotFrom
} from 'xstate';
import { assertTestCoverage, propertyTest, testPaths } from '../src/index.ts';
import { createPlaywrightSut } from '../src/playwright.ts';
import { FakePage } from './fakePage.ts';

const archive = createMachine({
  id: 'archive',
  initial: 'empty',
  schemas: {
    events: {
      WRITE: types<{ value: string }>(),
      READ: types<{}>(),
      RAED: types<{}>(),
      IGNORED: types<{}>()
    }
  },
  context: { value: '' },
  states: {
    empty: {
      on: {
        WRITE: ({ event }) => ({
          target: 'written',
          context: { value: event.value }
        })
      }
    },
    written: { on: { READ: { target: 'read' } } },
    read: { type: 'final' }
  }
});

// A run visits `written`, so transitions out of it are known. Only a function
// transition could enter `hidden`, and none does, so its `READ` stays unknown.
const unvisited = createMachine({
  id: 'unvisited',
  initial: 'empty',
  schemas: {
    events: { WRITE: types<{ value: string }>(), READ: types<{}>() }
  },
  states: {
    empty: { on: { WRITE: () => ({ target: 'written' }) } },
    written: {},
    hidden: { on: { READ: { target: 'written' } } }
  }
});

it('fails strict coverage and keeps exploring when required coverage is unknown', async () => {
  const { coverage } = await propertyTest(unvisited, {
    seed: 42,
    maxRuns: 10,
    batchRuns: 5,
    maxCommands: 8,
    events: { WRITE: fc.record({ value: fc.string() }) },
    until: { transitions: 1, stateNodes: 1, unknown: 'fail' }
  });
  expect(coverage.transitions.unknown).toHaveLength(1);
  expect(() =>
    assertTestCoverage(coverage, {
      transitions: 1,
      stateNodes: 1,
      unknown: 'fail'
    })
  ).toThrow(/transitions:.*unknown.*READ/);
  expect(coverage.exploration.stoppedBecause).toBe('budget');
  expect(() =>
    assertTestCoverage(coverage, { transitions: 1, stateNodes: 1 })
  ).not.toThrow();
  const planned = await testPaths(archive, {
    cases: { WRITE: [{ value: 'zip' }], RAED: [], IGNORED: [] }
  });
  expect(() =>
    assertTestCoverage(planned.coverage, {
      transitions: 1,
      stateNodes: 1,
      unknown: 'fail'
    })
  ).not.toThrow();
});

it('rejects an unhandled strict replay before creating the SUT', async () => {
  const create = vi.fn(() => ({ send: vi.fn() }));
  await expect(
    testPaths(archive, {
      fromEvents: [{ type: 'WRITE', value: 'zip' }, { type: 'RAED' }],
      strictReplay: true,
      sut: { create }
    })
  ).rejects.toThrow(/Unhandled replay event.*RAED/);
  expect(create).not.toHaveBeenCalled();
});

it('accepts an explicitly allowed replay no-op and sends it to the SUT', async () => {
  const send = vi.fn();
  await testPaths(archive, {
    fromEvents: [{ type: 'WRITE', value: 'zip' }, { type: 'IGNORED' }],
    strictReplay: { allowUnhandled: ({ event }) => event.type === 'IGNORED' },
    sut: { create: () => ({ send }) }
  });
  expect(send.mock.calls.map(([event]) => event.type)).toEqual([
    'WRITE',
    'IGNORED'
  ]);
});

it('rejects custom paths combined with strict fromEvents replay', async () => {
  await expect(
    testPaths(archive, { paths: [], fromEvents: [], strictReplay: true })
  ).rejects.toThrow(/cannot be combined with paths/);
});

it('uses the same starting snapshot for strict planning and execution', async () => {
  const written = archive.resolveState({
    value: 'written',
    context: { value: 'zip' }
  });
  const fromEvents = [{ type: 'READ' }] as const;
  const send = vi.fn();
  const sut = { create: () => ({ send }) };
  await expect(
    testPaths(archive, {
      start: {
        snapshot: written,
        serializeSnapshot: (snapshot) => archive.getPersistedSnapshot(snapshot)
      },
      fromEvents: [{ type: 'WRITE', value: 'ignored' }],
      strictReplay: true,
      sut
    })
  ).rejects.toThrow(/Unhandled replay event.*WRITE/);
  expect(send).not.toHaveBeenCalled();
  await testPaths(archive, {
    fromState: written,
    fromEvents,
    strictReplay: true,
    sut
  });
  expect(send).toHaveBeenCalledWith({ type: 'READ' }, expect.anything());
});

it('rejects open coverage dimensions in strict assertions', async () => {
  const { coverage } = await testPaths(archive, { fromEvents: [] });
  expect(coverage.states.unknown).toHaveLength(1);
  expect(() =>
    assertTestCoverage(coverage, { states: 1, unknown: 'fail' })
  ).toThrow(/states: unknown coverage/);
});

it('inherits the unknown coverage policy in nested stop conditions', async () => {
  const { coverage } = await propertyTest(unvisited, {
    seed: 42,
    maxRuns: 20,
    batchRuns: 5,
    events: { WRITE: fc.record({ value: fc.string() }) },
    until: { unknown: 'fail', any: [{ transitions: 1 }, { runs: 10 }] }
  });
  expect(coverage.transitions.unknown).toHaveLength(1);
  expect(coverage.exploration.completedRuns).toBe(10);
});

it('rejects a strict replay filtered out by toState', async () => {
  await expect(
    testPaths(archive, {
      fromEvents: [],
      strictReplay: true,
      toState: (snapshot) => snapshot.matches('written')
    })
  ).rejects.toThrow(/Strict replay did not reach/);
});

it('can require comparisons and reports an incomplete projection', async () => {
  const projection = {
    create: () => ({ send() {} }),
    projectModel: (snapshot: SnapshotFrom<typeof archive>) => snapshot.value
  };
  const { coverage } = await testPaths(archive, {
    fromEvents: [],
    sut: projection
  });
  expect(() => assertTestCoverage(coverage, { sutComparisons: 1 })).toThrow(
    /sutComparisons: 0 comparisons, expected at least 1/
  );
  const compared = await testPaths(archive, {
    fromEvents: [],
    sut: {
      ...projection,
      create: () => ({ send() {}, read: () => 'empty' })
    }
  });
  assertTestCoverage(compared.coverage, { sutComparisons: 1 });
});

it('accepts a targetless handler without extra model evaluations', async () => {
  const handle = vi.fn(() => ({}));
  const machine = createMachine({ on: { REFRESH: handle } });
  const fromEvents = [{ type: 'REFRESH' }] as const;
  await testPaths(machine, { fromEvents });
  const evaluations = handle.mock.calls.length;
  handle.mockClear();
  await testPaths(machine, { fromEvents, strictReplay: true });
  expect(handle).toHaveBeenCalledTimes(evaluations);
});

it('cleans up Playwright listeners and tracing when reset fails', async () => {
  const page = new FakePage();
  const resetError = new Error('reset failed');
  const attach = vi.fn(async () => {});
  const trace = 'xstate-test-reset-failure-trace.zip';
  const dispose = vi.fn(() => {
    expect(page.listenerCount('pageerror')).toBe(0);
    expect(page.tracingLog.at(-1)).toBe('stop ' + trace);
  });
  const sut = createPlaywrightSut<
    FakePage,
    SnapshotFrom<typeof archive>,
    EventFrom<typeof archive>
  >(page, {
    events: {},
    dispose,
    testInfo: { outputPath: (file) => file, attach },
    reset: () => {
      throw resetError;
    }
  });
  await expect(testPaths(archive, { fromEvents: [], sut })).rejects.toThrow(
    'reset failed'
  );
  expect(page.listenerCount('pageerror')).toBe(0);
  expect(page.listenerCount('console')).toBe(0);
  expect(page.listenerCount('response')).toBe(0);
  expect(dispose).toHaveBeenCalledOnce();
  expect(attach).toHaveBeenCalledWith('trace', {
    path: trace,
    contentType: 'application/zip'
  });
  expect(page.tracingLog.at(-1)).toBe('stop ' + trace);
});
