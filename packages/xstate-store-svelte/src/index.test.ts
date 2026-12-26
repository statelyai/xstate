import {
  createStore,
  createStoreLogic,
  createAtom,
  createSourceAtom,
  useSelector,
  useStore
} from './index.ts';

describe('@xstate/store-svelte', () => {
  describe('useSelector', () => {
    it('should create a Svelte-compatible readable store', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      const count$ = useSelector(store, (s) => s.context.count);

      let value: number | undefined;
      const unsubscribe = count$.subscribe((v) => {
        value = v;
      });

      expect(value).toBe(0);

      store.send({ type: 'inc' });
      expect(value).toBe(1);

      store.send({ type: 'inc' });
      expect(value).toBe(2);

      unsubscribe();
    });

    it('should use default selector when none provided', () => {
      const store = createStore({
        context: { count: 42 },
        on: {}
      });

      const snapshot$ = useSelector(store);

      let value: any;
      const unsubscribe = snapshot$.subscribe((v) => {
        value = v;
      });

      expect(value.context.count).toBe(42);
      unsubscribe();
    });

    it('should use custom comparison function', () => {
      const store = createStore({
        context: { items: [1, 2] },
        on: {
          same: (ctx) => ({ ...ctx, items: [1, 2] }),
          different: (ctx) => ({ ...ctx, items: [3, 4] })
        }
      });

      let updateCount = 0;
      const items$ = useSelector(
        store,
        (s) => s.context.items,
        (a, b) => JSON.stringify(a) === JSON.stringify(b)
      );

      const unsubscribe = items$.subscribe(() => {
        updateCount++;
      });

      expect(updateCount).toBe(1); // Initial

      store.send({ type: 'same' }); // Same content, should not trigger
      expect(updateCount).toBe(1);

      store.send({ type: 'different' }); // Different content
      expect(updateCount).toBe(2);

      unsubscribe();
    });

    it('should receive a change made while handling the initial value', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      const count$ = useSelector(store, (s) => s.context.count);

      const values: number[] = [];
      const unsubscribe = count$.subscribe((v) => {
        values.push(v);
        if (v === 0) {
          store.trigger.inc();
        }
      });

      expect(values).toEqual([0, 1]);

      unsubscribe();
    });

    it('should not repeat a value reported while subscribing', () => {
      let external = 0;
      const atom = createSourceAtom({
        getSnapshot: () => external,
        subscribe: (notify) => {
          external = 1;
          notify();
          return () => {};
        }
      });

      const values: unknown[] = [];
      const unsubscribe = useSelector(atom).subscribe((v) => {
        values.push(v);
      });

      expect(values).toEqual([1]);

      unsubscribe();
    });

    it('should unsubscribe if handling the initial value throws', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });
      const run = vi.fn(() => {
        throw new Error('boom');
      });

      expect(() =>
        useSelector(store, (s) => s.context.count).subscribe(run)
      ).toThrow('boom');
      store.trigger.inc();

      expect(run).toHaveBeenCalledTimes(1);
    });

    it('should clean up subscription on unsubscribe', () => {
      const store = createStore({
        context: { count: 0 },
        on: {
          inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
        }
      });

      const count$ = useSelector(store, (s) => s.context.count);

      let value: number | undefined;
      const unsubscribe = count$.subscribe((v) => {
        value = v;
      });

      expect(value).toBe(0);
      store.send({ type: 'inc' });
      expect(value).toBe(1);

      unsubscribe();

      // After unsubscribe, value should not update
      store.send({ type: 'inc' });
      expect(value).toBe(1);
    });
  });

  describe('useStore', () => {
    it('should create a store from store logic and input', () => {
      const counterLogic = createStoreLogic({
        context: (input: { initialCount: number }) => ({
          count: input.initialCount
        }),
        on: {
          inc: (ctx) => ({ count: ctx.count + 1 })
        }
      });
      const store = useStore(counterLogic, { initialCount: 10 });

      expect(store.getSnapshot().context.count).toBe(10);
      store.trigger.inc();
      expect(store.getSnapshot().context.count).toBe(11);
    });
  });

  describe('re-exports', () => {
    it('should re-export createStore from @xstate/store', () => {
      expect(createStore).toBeDefined();
      const store = createStore({
        context: { value: 'test' },
        on: {}
      });
      expect(store.get().context.value).toBe('test');
    });

    it('should re-export createAtom from @xstate/store', () => {
      expect(createAtom).toBeDefined();
      const atom = createAtom(123);
      expect(atom.get()).toBe(123);
    });
  });
});
