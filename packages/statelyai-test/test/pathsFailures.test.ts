import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMachine, types } from 'xstate';
import {
  ModelTestFailureError,
  testPaths,
  type TestSut
} from '../src/paths.ts';

// The `/paths` entry has no fast-check, so the failures option has to be
// resolved there too.

const counterMachine = createMachine({
  id: 'counter',
  schemas: {
    context: types<{ count: number }>(),
    events: { INC: types<{}>(), RESET: types<{}>() }
  },
  context: { count: 0 },
  on: {
    INC: ({ context }) => ({ context: { count: context.count + 1 } }),
    RESET: () => ({ context: { count: 0 } })
  }
});

type CounterSnapshot = ReturnType<typeof counterMachine.getInitialSnapshot>;
type CounterEvent = { type: 'INC' } | { type: 'RESET' };

function counterSut(
  buggy: () => boolean
): TestSut<CounterSnapshot, CounterEvent> {
  return {
    create: () => {
      let count = 0;
      return {
        send: (event) => {
          if (event.type === 'RESET') {
            count = 0;
          } else if (!(buggy() && count >= 2)) {
            count++;
          }
        },
        read: () => count
      };
    },
    projectModel: (snapshot) => snapshot.context.count
  };
}

const events = { INC: () => ({}), RESET: () => ({}) };

async function catchFailure(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error as ModelTestFailureError;
  }
  throw new Error('Expected the campaign to fail');
}

let dir: string;
let cwd: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'xstate-test-paths-failures-'));
  cwd = process.cwd();
});
afterEach(() => {
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
});

describe('testPaths() from @statelyai/test/paths with failures', () => {
  const options = (buggy: () => boolean) => ({
    events,
    sut: counterSut(buggy),
    stopWhen: (snapshot: CounterSnapshot) => snapshot.context.count >= 3
  });

  it('saves and replays a failure with failures: { dir }', async () => {
    let buggy = true;
    const run = () =>
      testPaths(counterMachine, {
        ...options(() => buggy),
        failures: { dir }
      });

    const first = await catchFailure(run);
    expect(first.summary).toMatch(/^Path \d+ \(.*\) failed/);
    const [key] = readdirSync(dir);
    expect(first.message).toContain(`Saved: ${join(dir, key)}`);

    const replayed = await catchFailure(run);
    expect(replayed.summary).toMatch(/\(replayed from /);

    buggy = false;
    await run();
    expect(readdirSync(join(dir, key))).toEqual([]);
  });

  it('saves and replays a failure in .xstate-test with failures: true', async () => {
    process.chdir(dir);
    const run = () =>
      testPaths(counterMachine, {
        ...options(() => true),
        failures: true
      });

    const first = await catchFailure(run);
    expect(first.message).toContain('Saved: .xstate-test');
    expect(existsSync(join(dir, '.xstate-test'))).toBe(true);

    const replayed = await catchFailure(run);
    expect(replayed.summary).toMatch(/\(replayed from .*\.xstate-test/);
  });

  it.each([
    ['false', { failures: false as const }],
    ['omitted', {}]
  ])('saves nothing when failures is %s', async (_, failures) => {
    process.chdir(dir);
    const failure = await catchFailure(() =>
      testPaths(counterMachine, { ...options(() => true), ...failures })
    );
    expect(failure.summary).toMatch(/^Path \d+ \(.*\) failed/);
    expect(failure.message).not.toContain('Saved:');
    expect(readdirSync(dir)).toEqual([]);
  });
});
