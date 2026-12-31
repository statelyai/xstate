import {
  createAtom,
  createAtomConfig,
  createStore,
  useAtom,
  useAtomState,
  useSelector,
  useStore
} from './index.ts';
import { z } from 'zod';

describe('@xstate/store-vue types', () => {
  it('uses atom config input in useAtomState', () => {
    const countAtom = createAtom(0);
    const countConfig = createAtomConfig(
      (input: { initialCount: number }) => input.initialCount
    );
    const optionalInputConfig = createAtomConfig(
      (_input?: { initialCount?: number }) => 0
    );
    const noInputConfig = createAtomConfig(0);

    const Component = () => {
      const [liveValue, liveAtom] = useAtomState(countAtom);
      liveValue.value satisfies number;
      liveAtom.set(1);

      const atomValue = useAtom(countConfig, { initialCount: 1 });
      atomValue.value satisfies number;

      useAtom(optionalInputConfig);
      useAtom(optionalInputConfig, { initialCount: 1 });
      useAtom(noInputConfig);

      useAtomState(
        countConfig,
        // @ts-expect-error required input
        undefined
      );

      const [count, atom] = useAtomState(countConfig, { initialCount: 1 });
      count.value satisfies number;
      atom.set((prev) => prev + 1);

      useAtomState(countConfig, {
        // @ts-expect-error wrong input
        initialCount: 'one'
      });

      useAtomState(optionalInputConfig);
      useAtomState(optionalInputConfig, { initialCount: 1 });
      useAtomState(noInputConfig);

      useAtomState(
        noInputConfig,
        // @ts-expect-error no input
        {}
      );

      return null;
    };

    Component;
  });

  it('infers schemas in useStore', () => {
    const Component = () => {
      const store = useStore({
        schemas: {
          context: z.object({ count: z.number(), label: z.string() }),
          events: {
            rename: z.object({ label: z.string() })
          },
          emitted: {
            renamed: z.object({ label: z.string() })
          }
        },
        context: {
          count: 0,
          label: 'ready'
        },
        on: {
          rename: (
            ctx: { count: number; label: string },
            ev: { label: string },
            enq
          ) => {
            enq.emit.renamed({ label: ev.label });
            return {
              ...ctx,
              label: ev.label
            };
          }
        }
      });

      store.getSnapshot().context.label satisfies string;
      store.trigger.rename({ label: 'done' });

      store.on('renamed', (event) => {
        event.label satisfies string;
      });

      store.trigger.rename(
        // @ts-expect-error
        {}
      );

      store.on(
        // @ts-expect-error
        'unknown',
        () => {}
      );

      return null;
    };

    Component;
  });

  it('infers snapshot type for selectorless useSelector calls', () => {
    const store = createStore({
      context: { count: 0, label: 'ready' },
      on: {}
    });

    const Component = () => {
      const snapshot = useSelector(store);
      snapshot.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      snapshot.value.context.count satisfies string;

      const count = useSelector(store, (s) => s.context.count);
      count.value satisfies number;

      const comparedSnapshot = useSelector(store, undefined, (a, b) => {
        a.context.count satisfies number;
        b.context.count satisfies number;
        return a.context.count === b.context.count;
      });
      comparedSnapshot.value.context.count satisfies number;

      const explicitCount = useSelector<typeof store, number>(
        store,
        (s) => s.context.count
      );
      explicitCount.value satisfies number;

      const explicitSnapshot = useSelector<typeof store>(store);
      explicitSnapshot.value.context.count satisfies number;

      const checkUnionSelector = (
        maybeSelector: ((s: ReturnType<typeof store.get>) => number) | undefined
      ) => {
        // @ts-expect-error selector cannot be a union of function and undefined
        useSelector(store, maybeSelector);
      };
      checkUnionSelector(undefined);

      return null;
    };

    Component;
  });
});
