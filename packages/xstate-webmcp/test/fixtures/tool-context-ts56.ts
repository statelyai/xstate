import { createActor, setup, types } from 'xstate';
import { z } from 'zod';
import { createWebMCP, type WebMCPToolContext } from '../../src/index.ts';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

declare function expectTrue<_T extends true>(): void;

const machine = setup({
  schemas: {
    context: types<{ notes: string[] }>(),
    events: { search: z.object({ query: z.string() }) }
  }
}).createMachine({
  context: { notes: [] },
  initial: 'ready',
  states: {
    // The inferred tag triggers TS2589 at the tool call without NoInfer.
    ready: { tags: ['ready'] }
  }
});
const actor = createActor(machine);

function sendSearch(query: string, { send }: WebMCPToolContext<typeof actor>) {
  send({ type: 'search', query });
}

createWebMCP(actor, {
  events: [],
  tools: ({ tool }) => ({
    search: tool({
      description: 'Search notes.',
      input: z.object({ query: z.string() }),
      execute({ query }, context) {
        expectTrue<Equal<typeof query, string>>();
        const snapshot = context.getSnapshot();
        expectTrue<Equal<typeof snapshot.context.notes, string[]>>();
        snapshot.hasTag('ready');
        // @ts-expect-error search requires a string query
        context.send({ type: 'search', query: 1 });
        return sendSearch(query, context);
      }
    })
  })
});
