import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createMachine, types } from 'xstate';
import { isEventDescriptorObject } from '../src/engine/eventDescriptors.ts';
import {
  ModelTestFailureError,
  propertyTest,
  replayTest
} from '../src/index.ts';

// idle --GO--> running --STOP--> idle. STOP while idle and GO while running
// are off-model: the model does not accept them.
const machine = createMachine({
  schemas: { events: { GO: types<{}>(), STOP: types<{}>() } },
  initial: 'idle',
  states: {
    idle: { on: { GO: { target: 'running' } } },
    running: { on: { STOP: { target: 'idle' } } }
  }
});

type Ev = { type: 'GO' } | { type: 'STOP' };

function sutWith(handle: (state: string, event: Ev) => string) {
  return {
    create: () => {
      let state = 'idle';
      return {
        send: (event: Ev) => {
          state = handle(state, event);
        },
        read: () => state
      };
    },
    projectModel: (snapshot: { value: unknown }) => snapshot.value
  };
}

const correct = (state: string, event: Ev) =>
  event.type === 'GO' && state === 'idle'
    ? 'running'
    : event.type === 'STOP' && state === 'running'
      ? 'idle'
      : state;

async function failureOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ModelTestFailureError) return error;
    throw error;
  }
  throw new Error('expected the campaign to fail');
}

describe('off-model events', () => {
  it('sends events the model would not accept and counts them', async () => {
    const result = await propertyTest(machine, {
      seed: 1,
      numRuns: 50,
      events: { GO: fc.constant({}), STOP: fc.constant({}) },
      sut: sutWith(correct)
    });
    expect(result.coverage.offModelSteps).toBeGreaterThan(0);
  });

  it('fails when the SUT reacts to an off-model event, and marks the step', async () => {
    const sut = sutWith((state, event) =>
      event.type === 'STOP' && state === 'idle'
        ? 'stopped'
        : correct(state, event)
    );
    const failure = await failureOf(
      propertyTest(machine, {
        seed: 1,
        numRuns: 50,
        events: { GO: fc.constant({}), STOP: fc.constant({}) },
        sut
      })
    );
    expect(failure.message).toMatch(/STOP \(off-model\)/);
    expect(failure.message).toMatch(/observed:\s+"stopped"/);
    await expect(
      replayTest(machine, failure.fixture!, { sut })
    ).rejects.toThrow(/STOP \(off-model\)/);
  });

  it("allows a refusal with offModel: 'rejected', as long as nothing changes", async () => {
    const refuses = (state: string, event: Ev) => {
      if (event.type === 'STOP' && state === 'idle') {
        throw new Error('409: not running');
      }
      return correct(state, event);
    };
    const failure = await failureOf(
      propertyTest(machine, {
        seed: 1,
        numRuns: 50,
        events: { GO: fc.constant({}), STOP: fc.constant({}) },
        sut: sutWith(refuses)
      })
    );
    expect(failure.message).toMatch(/SUT send failed for STOP \(off-model\)/);

    const result = await propertyTest(machine, {
      seed: 1,
      numRuns: 50,
      events: {
        GO: fc.constant({}),
        STOP: { generate: fc.constant({}), offModel: 'rejected' }
      },
      sut: sutWith(refuses)
    });
    expect(result.coverage.offModelSteps).toBeGreaterThan(0);

    // A refusal that still changes state is caught.
    const failure2 = await failureOf(
      propertyTest(machine, {
        seed: 1,
        numRuns: 50,
        events: {
          GO: fc.constant({}),
          STOP: { generate: fc.constant({}), offModel: 'rejected' }
        },
        sut: {
          create: () => {
            let state = 'idle';
            return {
              send: (event: Ev) => {
                if (event.type === 'STOP' && state === 'idle') {
                  state = 'broken';
                  throw new Error('409');
                }
                state = correct(state, event);
              },
              read: () => state
            };
          },
          projectModel: (snapshot: { value: unknown }) => snapshot.value
        }
      })
    );
    expect(failure2.message).toMatch(/STOP \(off-model, SUT rejected\)/);
  });

  it("never sends an off-model event marked offModel: 'unsendable'", async () => {
    const sent: string[] = [];
    const result = await propertyTest(machine, {
      seed: 1,
      numRuns: 50,
      events: {
        GO: { generate: fc.constant({}), offModel: 'unsendable' },
        STOP: { generate: fc.constant({}), offModel: 'unsendable' }
      },
      sut: sutWith((state, event) => {
        sent.push(`${state}:${event.type}`);
        if (correct(state, event) === state) {
          throw new Error(`cannot ${event.type} while ${state}`);
        }
        return correct(state, event);
      })
    });
    expect(result.coverage.offModelSteps).toBe(0);
    expect(sent).not.toContain('idle:STOP');
    expect(sent).not.toContain('running:GO');
  });

  it('classifies events in the current snapshot, so transitions that read self are on-model', async () => {
    const selfMachine = createMachine({
      schemas: { events: { GO: types<{}>() } },
      initial: 'waiting',
      states: {
        waiting: {
          on: {
            GO: ({ self }) =>
              self.getSnapshot().value === 'waiting'
                ? { target: 'done' }
                : undefined
          }
        },
        done: {}
      }
    });
    for (const mode of ['pure', 'executed'] as const) {
      const sent: string[] = [];
      const result = await propertyTest(selfMachine, {
        seed: 1,
        numRuns: 5,
        mode,
        events: { GO: { generate: fc.constant({}), offModel: 'unsendable' } },
        sut: {
          create: () => {
            let state = 'waiting';
            return {
              send: (event: { type: 'GO' }) => {
                sent.push(`${state}:${event.type}`);
                state = 'done';
              },
              read: () => state
            };
          },
          projectModel: (snapshot: { value: unknown }) => snapshot.value
        }
      });
      expect(sent).toContain('waiting:GO');
      expect(sent).not.toContain('done:GO');
      expect(result.coverage.offModelSteps).toBe(0);
    }
  });

  it('lets state error handling recover from a transition that throws', async () => {
    const recovering = createMachine({
      schemas: { events: { GO: types<{}>() } },
      initial: 'idle',
      states: {
        idle: {
          on: {
            GO: () => {
              throw new Error('guard failed');
            }
          },
          onError: () => ({ target: 'recovered' })
        },
        recovered: {}
      }
    });
    // Only the actor runtime routes errors to onError, so this needs executed mode.
    const result = await propertyTest(recovering, {
      seed: 1,
      numRuns: 5,
      mode: 'executed',
      events: { GO: { generate: fc.constant({}), offModel: 'unsendable' } },
      sut: {
        create: () => {
          let state = 'idle';
          return {
            send: () => {
              state = 'recovered';
            },
            read: () => state
          };
        },
        projectModel: (snapshot: { value: unknown }) => snapshot.value
      }
    });
    expect(result.coverage.offModelSteps).toBe(0);
  });

  it('does not seed targeted search with prefixes that contain off-model steps', async () => {
    const counter = createMachine({
      schemas: { events: { GO: types<{}>(), STOP: types<{}>() } },
      context: { count: 0 },
      initial: 'idle',
      states: {
        idle: {
          on: {
            GO: ({ context }) => ({
              target: 'running',
              context: { count: context.count + 1 }
            })
          }
        },
        running: { on: { STOP: { target: 'idle' } } }
      }
    });
    const result = await propertyTest(counter, {
      seed: 2,
      maxCommands: 6,
      events: {
        GO: fc.constant({}),
        STOP: { generate: fc.constant({}), offModel: 'rejected' }
      },
      target: ({ snapshot }) => (snapshot as any).context.count,
      frontiers: { strategy: 'target' },
      batchRuns: 10,
      maxRuns: 60,
      sut: {
        create: () => {
          let state = 'idle';
          return {
            send: (event: Ev) => {
              if (event.type === 'STOP' && state === 'idle') {
                throw new Error('409');
              }
              state = correct(state, event);
            },
            read: () => state
          };
        },
        projectModel: (snapshot: { value: unknown }) => snapshot.value
      }
    });
    expect(result.coverage.offModelSteps).toBeGreaterThan(0);
  });

  it('treats an object with only generate and offModel as a descriptor', () => {
    expect(
      isEventDescriptorObject({ generate: () => ({}), offModel: 'ignored' })
    ).toBe(true);
  });
});
