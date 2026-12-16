import * as fc from 'fast-check';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMachine, types } from 'xstate';
import { getPathsFromEvents } from 'xstate/graph';
import {
  ModelTestFailureError,
  testPaths,
  type TestSut
} from '../src/index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'xstate-test-paths-replay-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function catchFailure(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error('Expected the run to fail');
}

describe('testPaths() failure replay', () => {
  it('does not save a path divergence, which a fixture cannot replay', async () => {
    const planned = createMachine({
      id: 'review',
      initial: 'pending',
      states: {
        pending: { on: { APPROVE: { target: 'approved' } } },
        approved: {}
      }
    });
    const changed = createMachine({
      id: 'review',
      initial: 'pending',
      states: {
        pending: { on: { APPROVE: { target: 'pending' } } },
        approved: {}
      }
    });
    const paths = getPathsFromEvents(planned, [{ type: 'APPROVE' }]);

    const failure = (await catchFailure(() =>
      testPaths(changed, { paths, failures: { dir, key: 'review' } })
    )) as ModelTestFailureError;
    expect(failure).toBeInstanceOf(ModelTestFailureError);
    expect(failure.summary).toMatch(/path diverged at step 1/);
    expect(failure.fixture).toBeUndefined();
    expect(failure.message).not.toContain('Saved:');
    expect(readdirSync(dir)).toEqual([]);
  });

  it("replays saved failures before planning paths with replay: 'only'", async () => {
    const counter = createMachine({
      id: 'counter',
      schemas: {
        context: types<{ count: number }>(),
        events: { INC: types<{}>() }
      },
      context: { count: 0 },
      on: { INC: ({ context }) => ({ context: { count: context.count + 1 } }) }
    });
    const sut: TestSut<
      ReturnType<typeof counter.getInitialSnapshot>,
      { type: 'INC' }
    > = {
      create: () => {
        let count = 0;
        return {
          send: () => {
            count = Math.min(count + 1, 1);
          },
          read: () => count
        };
      },
      projectModel: (snapshot) => snapshot.context.count
    };
    const events = { INC: fc.constant({}) };
    const store = { dir, key: 'counter' };

    const first = await catchFailure(() =>
      testPaths(counter, {
        events,
        sut,
        fromEvents: [{ type: 'INC' }, { type: 'INC' }],
        failures: store
      })
    );
    expect(first).toBeInstanceOf(ModelTestFailureError);

    const replayed = await catchFailure(() =>
      testPaths(counter, {
        events,
        sut,
        limit: 50,
        failures: { ...store, replay: 'only' }
      })
    );
    expect(replayed).toBeInstanceOf(ModelTestFailureError);
    expect((replayed as ModelTestFailureError).summary).toMatch(
      /replayed from/
    );

    // Without an explicit key, the default key depends on the planned paths,
    // so a planning failure still throws instead of passing on an empty lookup.
    const unkeyed = await catchFailure(() =>
      testPaths(counter, {
        events,
        sut,
        limit: 50,
        failures: { dir, replay: 'only' }
      })
    );
    expect(unkeyed.message).toMatch(/Path generation exceeded `limit`/);
  });
});
