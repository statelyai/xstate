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
        useSelector(store, maybeSelector);
      };
      checkUnionSelector(undefined);

      return null;
    };

    Component;
  });

  it('supports selectorless useSelector calls with two explicit type arguments', () => {
    const store = createStore({
      context: { count: 0, label: 'ready' },
      on: {}
    });

    type Snapshot = ReturnType<typeof store.get>;
    type CountSnapshot = { context: { count: number } };

    const Component = () => {
      const explicitOneArgCompared = useSelector<typeof store>(
        store,
        undefined,
        (a, b) => {
          a.context.count satisfies number;
          b.context.count satisfies number;
          return a.context.count === b.context.count;
        }
      );
      explicitOneArgCompared.value.context.count satisfies number;

      const omittedSelector = useSelector<typeof store, Snapshot>(store);
      omittedSelector.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      omittedSelector.value.context.count satisfies string;

      const undefinedSelector = useSelector<typeof store, Snapshot>(
        store,
        undefined
      );
      undefinedSelector.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      undefinedSelector.value.context.count satisfies string;

      const comparedSnapshot = useSelector<typeof store, Snapshot>(
        store,
        undefined,
        (a, b) => {
          a.context.count satisfies number;
          b.context.count satisfies number;
          return a.context.count === b.context.count;
        }
      );
      comparedSnapshot.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      comparedSnapshot.value.context.count satisfies string;

      const supertypeOmitted = useSelector<typeof store, CountSnapshot>(store);
      supertypeOmitted.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      supertypeOmitted.value.context.count satisfies string;
      // @ts-expect-error label is not on CountSnapshot
      supertypeOmitted.value.context.label;

      const supertypeUndefined = useSelector<typeof store, CountSnapshot>(
        store,
        undefined
      );
      supertypeUndefined.value.context.count satisfies number;
      // @ts-expect-error count is number, not string
      supertypeUndefined.value.context.count satisfies string;

      const supertypeCompared = useSelector<typeof store, CountSnapshot>(
        store,
        undefined,
        (a, b) => {
          a.context.count satisfies number;
          b.context.count satisfies number;
          return a.context.count === b.context.count;
        }
      );
      supertypeCompared.value.context.count satisfies number;

      const unknownOmitted = useSelector<typeof store, unknown>(store);
      unknownOmitted.value satisfies unknown;
      // @ts-expect-error unknown is not assignable to number
      unknownOmitted.value satisfies number;

      const unknownUndefined = useSelector<typeof store, unknown>(
        store,
        undefined
      );
      unknownUndefined.value satisfies unknown;
      // @ts-expect-error unknown is not assignable to number
      unknownUndefined.value satisfies number;

      const unknownCompared = useSelector<typeof store, unknown>(
        store,
        undefined,
        (a, b) => {
          a satisfies unknown;
          b satisfies unknown;
          // @ts-expect-error a is unknown, not number
          a satisfies number;
          // @ts-expect-error b is unknown, not number
          b satisfies number;
          return a === b;
        }
      );
      unknownCompared.value satisfies unknown;

      // @ts-expect-error number is not a snapshot supertype of store
      useSelector<typeof store, number>(store);

      // @ts-expect-error number is not a snapshot supertype of store
      useSelector<typeof store, number>(store, undefined);

      const checkExplicitUnionSelector = (
        maybeIdentity: ((s: Snapshot) => Snapshot) | undefined
      ) => {
        useSelector<typeof store, Snapshot>(store, maybeIdentity);
      };
      checkExplicitUnionSelector(undefined);

      return null;
    };

    Component;
  });
});

it('includes the full snapshot when the selector can be undefined', () => {
  const store = createStore({ context: { count: 0 }, on: {} });
  const check = (
    selector: ((snapshot: ReturnType<typeof store.get>) => number) | undefined
  ) => {
    const result = useSelector(store, selector).value;
    result satisfies number | ReturnType<typeof store.get>;
    // @ts-expect-error The result can also be the full snapshot.
    result satisfies number;
  };
  void check;
});

it('keeps an explicitly selected function type without a selector', () => {
  type Fn = () => number;
  const check = (store: import('@xstate/store').Readable<Fn>) => {
    const value = useSelector<typeof store, Fn | undefined>(
      store,
      undefined
    ).value;
    value satisfies Fn | undefined;
  };
  void check;
});
