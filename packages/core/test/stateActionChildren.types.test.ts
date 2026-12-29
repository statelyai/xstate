import {
  createCallbackLogic,
  createMachine,
  setup,
  types,
  type ActorRefFrom
} from '../src/index.ts';

const worker = createCallbackLogic<{ type: 'ping' }>(() => {});
const schemas = { children: { slot: types<ActorRefFrom<typeof worker>>() } };

it('checks declared child ids and events in entry and exit', () => {
  setup({ schemas }).createMachine({
    entry: ({ children }, enq) => {
      children.slot?.send({ type: 'ping' });
      enq.sendTo('slot', { type: 'ping' });
      // @ts-expect-error the child may be absent
      children.slot.send({ type: 'ping' });
      // @ts-expect-error undeclared child
      children.other;
      // @ts-expect-error the child only accepts ping
      children.slot?.send({ type: 'wrong' });
      return { children };
    },
    initial: 'active',
    states: {
      active: {
        exit: ({ children }) => {
          children.slot?.send({ type: 'ping' });
          // @ts-expect-error undeclared child
          children.other;
          // @ts-expect-error the child only accepts ping
          children.slot?.send({ type: 'wrong' });
          return { children: { ...children } };
        }
      }
    }
  });
});

it('allows dynamic child ids without a children schema', () => {
  createMachine({
    entry: ({ children }) => {
      children.dynamic?.send({ type: 'ping' });
    }
  });
});

it('returns distinct child references alongside context patches', () => {
  const logger = createCallbackLogic<{ type: 'log' }>(() => {});

  createMachine({
    schemas: {
      context: types<{ count: number }>(),
      children: {
        ...schemas.children,
        logger: types<ActorRefFrom<typeof logger>>()
      }
    },
    context: { count: 0 },
    entry: ({ children, context }) => {
      children.logger?.send({ type: 'log' });
      // @ts-expect-error only the worker accepts ping
      children.logger?.send({ type: 'ping' });
      return {
        children: { ...children },
        context: { count: context.count + 1 }
      };
    },
    exit: ({ children }) => ({ children })
  });
});

it('rejects invalid child and context patches', () => {
  setup({
    schemas: { ...schemas, context: types<{ count: number }>() }
  }).createMachine({
    context: { count: 0 },
    // @ts-expect-error a child must be an actor
    entry: ({ children }) => ({ children: { ...children, extra: 42 } }),
    // @ts-expect-error count must be a number
    exit: ({ children }) => ({ children, context: { count: 'wrong' } })
  });
});
