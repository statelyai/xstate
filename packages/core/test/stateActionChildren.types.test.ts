import ts from 'typescript';
import {
  createCallbackLogic,
  createMachine,
  createStateConfig,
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
    exit: ({ children }) => ({ children: { ...children, slot: undefined } }),
    initial: 'active',
    states: {
      active: {
        entry: ({ children }) => ({ children: { slot: children.slot } }),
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

  const children = {
    ...schemas.children,
    logger: types<ActorRefFrom<typeof logger>>()
  };

  createMachine({
    schemas: { context: types<{ count: number }>(), children },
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

  setup({ schemas: { children } }).createMachine({
    // @ts-expect-error the logger cannot receive the worker's events
    exit: ({ children }) => ({ children: { slot: children.logger } })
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

declare const workerRef: ActorRefFrom<typeof worker>;

it('requires actor instances in standalone state config returns', () => {
  createStateConfig({
    // @ts-expect-error a bare reference is not an actor instance
    entry: () => ({ children: { slot: workerRef } })
  });
});

it('checks child patches with exact optional properties', () => {
  const options: ts.CompilerOptions = {
    strict: true,
    exactOptionalPropertyTypes: true,
    noEmit: true,
    allowImportingTsExtensions: true,
    module: ts.ModuleKind.NodeNext,
    target: ts.ScriptTarget.ESNext,
    types: ['vitest/globals']
  };
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([__filename], options, host);
  const source = program.getSourceFile(__filename)!;
  expect(
    ts.formatDiagnostics(program.getSemanticDiagnostics(source), host)
  ).toBe('');
}, 60_000);
