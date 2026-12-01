import { createAsyncLogic, setup, types, type EventObject } from 'xstate';

export function createWorkflowMachine(
  runTask: (signal: AbortSignal) => Promise<string>,
  completionDelay: number
) {
  const task = createAsyncLogic({
    schemas: { output: types<string>() },
    run: ({ signal }) => runTask(signal)
  });
  return setup({
    actors: { task },
    delays: { completion: completionDelay },
    schemas: {
      context: types<{ result: string | null }>(),
      events: {
        START: types<void>(),
        CANCEL: types<void>(),
        REPLACE: types<void>(),
        'xstate.timer': types<{ occurrence: number; event: EventObject }>()
      }
    }
  }).createMachine({
    id: 'cluster-workflow',
    version: '1',
    context: { result: null as string | null },
    initial: 'idle',
    states: {
      idle: { on: { START: { target: 'working' } } },
      working: {
        invoke: {
          src: 'task',
          onDone: ({ event }) => ({
            target: 'waiting',
            context: { result: event.output }
          }),
          onError: { target: 'failed' }
        }
      },
      waiting: {
        on: {
          CANCEL: { target: 'cancelled' },
          REPLACE: { target: 'waiting', reenter: true }
        },
        after: { completion: { target: 'completed' } }
      },
      cancelled: { type: 'final' },
      completed: { type: 'final' },
      failed: { type: 'final' }
    }
  });
}
