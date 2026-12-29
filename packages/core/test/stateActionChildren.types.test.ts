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
      // @ts-expect-error undeclared child
      children.other;
      // @ts-expect-error the child only accepts ping
      children.slot?.send({ type: 'wrong' });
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
