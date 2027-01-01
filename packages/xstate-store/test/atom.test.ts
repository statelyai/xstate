import {
  createStore,
  createAtom,
  createAtomConfig,
  createAsyncAtom,
  createReducerAtom
} from '../src/index.ts';

it('creates an atom', () => {
  const atom = createAtom(42);

  expect(atom.get()).toBe(42);
});

it('creates an atom from atom config', () => {
  const config = createAtomConfig(42);
  const atom = config.createAtom();
  const otherAtom = config.createAtom();

  atom.set(100);

  expect(atom.get()).toBe(100);
  expect(otherAtom.get()).toBe(42);
});

it('creates an atom from atom config and input', () => {
  const config = createAtomConfig((input: { initialCount: number }) => {
    return input.initialCount;
  });
  const atom = config.createAtom({ initialCount: 10 });

  expect(atom.get()).toBe(10);
});

it('sets the value of the atom using a function', () => {
  const atom = createAtom(0);

  atom.set((prev) => prev + 1);

  expect(atom.get()).toBe(1);

  atom.set((prev) => prev + 1);

  expect(atom.get()).toBe(2);
});

it('does not subscribe a writable atom to reads inside its updater', () => {
  const source = createAtom(1);
  const target = createAtom(10);
  const observer = vi.fn();
  const subscription = target.subscribe(observer);

  target.set((previous) => previous + source.get());
  source.set(2);

  expect(target.get()).toBe(11);
  expect(observer.mock.calls).toEqual([[11]]);
  subscription.unsubscribe();
});

it('drains notifications before rethrowing the first subscriber error', () => {
  const source = createAtom(0);
  const unrelated = createAtom(0);
  const error = new Error('subscriber failed');
  const first = source.subscribe(() => {
    throw error;
  });
  const observer = vi.fn();
  const second = source.subscribe(observer);
  const other = unrelated.subscribe(vi.fn());

  expect(() => source.set(1)).toThrow(error);
  expect(observer.mock.calls).toEqual([[1]]);
  unrelated.set(1);
  expect(observer.mock.calls).toEqual([[1]]);
  expect(() => source.set(2)).toThrow(error);
  expect(observer.mock.calls).toEqual([[1], [2]]);

  first.unsubscribe();
  second.unsubscribe();
  other.unsubscribe();
});

it('rethrows undefined and still delivers reentrant notifications', () => {
  const source = createAtom(0);
  const nested = createAtom(0);
  const order: string[] = [];
  const subscriptions = [
    nested.subscribe(() => {
      order.push('nested');
      throw undefined;
    }),
    nested.subscribe(() => {
      order.push('nested-second');
      throw new Error('later error');
    }),
    source.subscribe(() => {
      order.push('first');
      nested.set(1);
    }),
    source.subscribe(() => {
      order.push('second');
    })
  ];
  let didThrow = false;
  try {
    source.set(1);
  } catch (error) {
    didThrow = true;
    expect(error).toBeUndefined();
  }
  expect(didThrow).toBe(true);
  expect(order).toEqual(['first', 'second', 'nested', 'nested-second']);
  subscriptions.forEach((subscription) => subscription.unsubscribe());
});

it('can set the value to undefined', () => {
  const atom = createAtom<number | undefined>(1);
  expect(atom.get()).toBe(1);

  atom.set(undefined);
  expect(atom.get()).toBe(undefined);
});

it('does not notify when setting undefined on an already-undefined writable atom', () => {
  const atom = createAtom<number | undefined>(undefined);
  const listener = vi.fn();
  atom.subscribe(listener);

  atom.set(undefined);
  atom.set(() => undefined);

  expect(listener).not.toHaveBeenCalled();

  atom.set(1);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(listener).toHaveBeenLastCalledWith(1);

  atom.set(undefined);
  expect(listener).toHaveBeenCalledTimes(2);
  expect(listener).toHaveBeenLastCalledWith(undefined);

  atom.set(undefined);
  expect(listener).toHaveBeenCalledTimes(2);
});

it('does not notify subscribers when a computed atom stays undefined across updates', () => {
  const source = createAtom({
    count: 0,
    target: undefined as string | undefined
  });
  const selected = createAtom(() => source.get().target);
  const derived = createAtom(() => selected.get() ?? 'none');
  const selectedListener = vi.fn();
  const derivedListener = vi.fn();

  selected.subscribe(selectedListener);
  derived.subscribe(derivedListener);

  expect(selected.get()).toBeUndefined();
  expect(derived.get()).toBe('none');

  source.set({ count: 1, target: undefined });
  source.set({ count: 2, target: undefined });

  expect(selectedListener).not.toHaveBeenCalled();
  expect(derivedListener).not.toHaveBeenCalled();

  source.set({ count: 3, target: 'a' });
  expect(selectedListener).toHaveBeenCalledTimes(1);
  expect(selectedListener).toHaveBeenLastCalledWith('a');
  expect(derivedListener).toHaveBeenCalledTimes(1);
  expect(derivedListener).toHaveBeenLastCalledWith('a');

  source.set({ count: 4, target: undefined });
  expect(selectedListener).toHaveBeenCalledTimes(2);
  expect(selectedListener).toHaveBeenLastCalledWith(undefined);

  source.set({ count: 5, target: undefined });
  expect(selectedListener).toHaveBeenCalledTimes(2);
});

it('retries a computed atom after a failed initial evaluation without exposing internal sentinels', () => {
  let attempts = 0;
  const computed = createAtom(() => {
    attempts++;
    if (attempts === 1) {
      throw new Error('initial failure');
    }
    return 1;
  });

  expect(() => computed.get()).toThrow('initial failure');
  expect(computed.get()).toBe(1);
});

it('keeps throwing instead of returning the previous value while the getter fails', () => {
  const store = createStore({
    context: { user: { name: 'Ann' } as { name: string } | null },
    on: {
      logout: () => ({ user: null }),
      login: (_, event: { name: string }) => ({ user: { name: event.name } })
    }
  });
  const name = store.select((context) => context.user!.name);

  expect(name.get()).toBe('Ann');
  store.trigger.logout();
  expect(() => name.get()).toThrow(TypeError);
  expect(() => name.get()).toThrow(TypeError);

  store.trigger.login({ name: 'Bob' });
  expect(name.get()).toBe('Bob');
});

it('notifies subscribers again after a getter further up the chain fails', () => {
  const source = createAtom(1);
  const parsed = createAtom(() => {
    if (source.get() === 0) {
      throw new Error('invalid');
    }
    return source.get();
  });
  const doubled = createAtom(() => parsed.get() * 2);
  const label = createAtom(() => `${doubled.get()} of ${source.get()}`);
  const log = vi.fn();
  label.subscribe(log);

  expect(() => source.set(0)).toThrow('invalid');
  source.set(2);
  source.set(3);

  expect(log.mock.calls).toEqual([['4 of 2'], ['6 of 3']]);
});

it('updates an atom that handles the error of another atom', () => {
  const text = createAtom('1');
  const parsed = createAtom(() => JSON.parse(text.get()) as number);
  const safe = createAtom(() => {
    try {
      return parsed.get();
    } catch {
      return 'invalid';
    }
  });
  const log = vi.fn();
  safe.subscribe(log);

  text.set('{');
  expect(safe.get()).toBe('invalid');
  text.set('{{');
  text.set('1');

  expect(log.mock.calls).toEqual([['invalid'], [1]]);
});

it('notifies subscribers after a read has already seen the recovery', () => {
  const names: Record<string, string> = { a: 'Ann' };
  const store = createStore({
    context: { id: 'a', count: 0 },
    on: {
      open: (context, event: { id: string }) => ({ ...context, id: event.id }),
      tick: (context) => ({ ...context, count: context.count + 1 })
    }
  });
  const name = store.select((context) => names[context.id].toUpperCase());
  const log = vi.fn();
  name.subscribe(log);

  expect(() => store.trigger.open({ id: 'b' })).toThrow(TypeError);
  names.b = 'Bob';
  expect(name.get()).toBe('BOB');
  store.trigger.tick();
  store.trigger.tick();

  expect(log.mock.calls).toEqual([['BOB']]);
});

it('recovers on the first read when only the cause outside the atoms changed', () => {
  const names: Record<string, string> = {};
  const store = createStore({
    context: { id: 'a', count: 0 },
    on: {
      tick: (context) => ({ ...context, count: context.count + 1 })
    }
  });
  const id = store.select((context) => context.id);
  const name = createAtom(() => names[id.get()].toUpperCase());

  expect(() => name.get()).toThrow(TypeError);
  store.trigger.tick();
  names.a = 'Ann';
  expect(name.get()).toBe('ANN');

  const log = vi.fn();
  name.subscribe(log);
  store.trigger.tick();
  expect(log).not.toHaveBeenCalled();
});

it('notifies subscribers after an error even if the value is the same', () => {
  const store = createStore({
    context: { user: { name: 'Ann' } as { name: string } | null },
    on: {
      logout: () => ({ user: null }),
      login: (_, event: { name: string }) => ({ user: { name: event.name } })
    }
  });
  const name = store.select((context) => context.user!.name);
  let view = '';
  const render = () => {
    try {
      view = name.get();
    } catch {
      view = 'signed out';
    }
  };
  name.subscribe(render);

  expect(() => store.trigger.logout()).toThrow(TypeError);
  render();
  expect(view).toBe('signed out');

  store.trigger.login({ name: 'Ann' });
  expect(view).toBe('Ann');
});

it('runs a failing getter once per change', () => {
  const source = createAtom(1);
  const getter = vi.fn(() => {
    if (source.get() === 0) {
      throw new Error('invalid');
    }
    return source.get();
  });
  const parsed = createAtom(getter);
  const doubled = createAtom(() => parsed.get() * 2);
  const label = createAtom(() => `#${doubled.get()}`);
  label.subscribe(() => {});
  getter.mockClear();

  expect(() => source.set(0)).toThrow('invalid');
  expect(getter).toHaveBeenCalledTimes(1);
});

it('can subscribe to atom changes', () => {
  const log = vi.fn();
  const atom = createAtom(0);

  atom.subscribe(log);

  atom.set(1);

  expect(log).toHaveBeenCalledWith(1);

  atom.set(2);

  expect(log).toHaveBeenCalledWith(2);
});

it('can unsubscribe from atom changes', () => {
  const log = vi.fn();
  const atom = createAtom(0);

  const sub = atom.subscribe(log);

  atom.set(1);

  expect(log).toHaveBeenCalledWith(1);

  sub.unsubscribe();

  atom.set(2);

  expect(log).toHaveBeenCalledTimes(1);
});

it('can create a combined atom', () => {
  const nameAtom = createAtom('a');
  const numAtom = createAtom(3);
  const combinedAtom = createAtom(() => nameAtom.get().repeat(numAtom.get()));

  expect(combinedAtom.get()).toBe('aaa');

  nameAtom.set('b');

  expect(combinedAtom.get()).toBe('bbb');

  numAtom.set(5);
});

it('allows updates to a computed dependency during a subscription callback', () => {
  const atom = createAtom({ a: 0, b: 0, c: 0 });

  const a0 = createAtom(() => atom.get().a);
  const a1 = createAtom(() => a0.get());
  a1.subscribe(() => atom.set((ctx) => ({ ...ctx, b: ctx.a })));

  const b0 = createAtom(() => atom.get().b);
  const b1 = createAtom(() => b0.get());
  b1.subscribe(() => atom.set((ctx) => ({ ...ctx, c: ctx.b })));

  atom.set((ctx) => ({ ...ctx, a: ctx.a + 1 }));
  atom.set((ctx) => ({ ...ctx, a: ctx.a + 1 }));
  atom.set((ctx) => ({ ...ctx, a: ctx.a + 1 }));

  expect(a0.get()).toBe(3);
  expect(a1.get()).toBe(3);
  expect(b0.get()).toBe(3);
  expect(b1.get()).toBe(3);
  expect(atom.get().a).toBe(3);
  expect(atom.get().b).toBe(3);
  expect(atom.get().c).toBe(3);
});

it('does not loop when updating a computed dependency which affects an atoms own state', () => {
  const count = createAtom(0);
  const a = createAtom(() => count.get());

  a.subscribe(() => count.set((val) => val + 1));

  count.set((val) => val + 1);

  expect(a.get()).toBe(2);
  expect(count.get()).toBe(2);
});

it('works with a mix of atoms and stores', () => {
  const countAtom = createAtom(0);
  const store = createStore({
    context: { name: 'David' },
    on: {
      nameUpdated: (_, event: { name: string }) => ({
        name: event.name
      })
    }
  });

  const log = vi.fn();

  const combinedAtom = createAtom(
    () => store.get().context.name + ` ${countAtom.get()}`
  );

  combinedAtom.subscribe(log);

  expect(combinedAtom.get()).toBe('David 0');

  store.send({ type: 'nameUpdated', name: 'John' });

  expect(combinedAtom.get()).toBe('John 0');

  countAtom.set(1);

  expect(log).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenCalledWith('John 1');
  expect(countAtom.get()).toBe(1);
  expect(combinedAtom.get()).toBe('John 1');
});

it('works with stores', () => {
  const nameStore = createStore({
    context: { name: 'David' },
    on: {
      nameUpdated: (context, event: { name: string }) => ({
        name: event.name
      })
    }
  });

  const countStore = createStore({
    context: { count: 0 },
    on: {
      increment: (context) => ({ count: context.count + 1 })
    }
  });

  const combinedAtom = createAtom(
    () => nameStore.get().context.name + ` ${countStore.get().context.count}`
  );

  expect(combinedAtom.get()).toBe('David 0');

  nameStore.trigger.nameUpdated({ name: 'John' });

  expect(combinedAtom.get()).toBe('John 0');

  countStore.trigger.increment();

  expect(combinedAtom.get()).toBe('John 1');
});

it('works with selectors', () => {
  const store = createStore({
    context: { name: 'David', count: 0 },
    on: {
      increment: (context) => ({ ...context, count: context.count + 1 })
    }
  });

  const count = store.select((ctx) => ctx.count);

  const combinedAtom = createAtom(() => 2 * count.get());

  expect(combinedAtom.get()).toBe(0);

  store.trigger.increment();

  expect(combinedAtom.get()).toBe(2);
});

it('allows sending events to the store during a selector subscription', () => {
  const store = createStore({
    context: { a: 0, b: 0 },
    on: {
      a: (context) => ({ ...context, a: context.a + 1 }),
      b: (context) => ({ ...context, b: context.b + 1 })
    }
  });

  const a = store.select((context) => context.a);
  a.subscribe(() => store.trigger.b());

  store.trigger.a();
  store.trigger.a();
  store.trigger.a();

  expect(store.get().context.a).toBe(3);
  expect(store.get().context.b).toBe(3);
});

it('works with selectors (get API)', () => {
  const store = createStore({
    context: { name: 'David', count: 0 },
    on: {
      increment: (context) => ({ ...context, count: context.count + 1 })
    }
  });

  const count = store.select((ctx) => ctx.count);

  const combinedAtom = createAtom(() => 2 * count.get());

  expect(combinedAtom.get()).toBe(0);

  store.trigger.increment();

  expect(combinedAtom.get()).toBe(2);
});

it('combined atoms should be read-only', () => {
  const atom1 = createAtom(0);
  const atom2 = createAtom(1);
  const combinedAtom = createAtom(() => atom1.get() + atom2.get());

  expect(combinedAtom.get()).toBe(1);

  // @ts-expect-error
  combinedAtom.set?.(2);

  expect(combinedAtom.get()).toBe(1);
});

it('combined atom getters accept only prev as an argument', () => {
  const atom = createAtom(1);

  createAtom<number>(
    // @ts-expect-error — two-arg (read, prev) signature is no longer supported
    (_read, _prev) => atom.get()
  );

  // prev is valid
  createAtom<number>((prev) => atom.get() + (prev ?? 0));
});

it('conditionally read atoms are properly read in combined atoms', () => {
  const atom1 = createAtom(true);
  const atom2 = createAtom(false);
  const activatorAtom = createAtom<'inactive' | 'active'>('inactive');
  const combinedAtom = createAtom(() =>
    activatorAtom.get() === 'active' ? atom1.get() : atom2.get()
  );

  expect(combinedAtom.get()).toBe(false);

  activatorAtom.set('active');

  expect(combinedAtom.get()).toBe(true);

  activatorAtom.set('inactive');

  expect(combinedAtom.get()).toBe(false);
});

it('conditionally read atoms are properly unsubscribed when no longer needed', () => {
  const atom1 = createAtom(true);
  const activatorAtom = createAtom<'inactive' | 'active'>('active');
  const combinedAtom = createAtom(() =>
    activatorAtom.get() === 'active' ? atom1.get() : {}
  );

  const vals: any[] = [];

  combinedAtom.subscribe((val) => {
    vals.push(val);
  });

  expect(vals).toEqual([]);

  atom1.set(false);

  expect(vals).toEqual([false]);

  atom1.set(true);

  expect(vals).toEqual([false, true]);

  activatorAtom.set('inactive');

  // From here, atom1 should no longer be subscribed to
  // Without the unsubscribe logic, this would be [false, true, {}, {}, ...]

  expect(vals).toEqual([false, true, {}]);

  atom1.set(false);

  expect(vals).toEqual([false, true, {}]);

  atom1.set(true);

  expect(vals).toEqual([false, true, {}]);

  // Subscribing again should cause atom1 to be subscribed again

  activatorAtom.set('active');

  expect(vals).toEqual([false, true, {}, true]);

  atom1.set(false);

  expect(vals).toEqual([false, true, {}, true, false]);
});

it('handles diamond dependencies with single update', () => {
  const log = vi.fn();
  const sourceAtom = createAtom(1);

  const pathA = createAtom(() => sourceAtom.get() * 2);
  const pathB = createAtom(() => sourceAtom.get() * 3);

  const bottomAtom = createAtom(() => pathA.get() + pathB.get());

  bottomAtom.subscribe((x) => {
    log(x);
  });

  // Initial value: (1 * 2) + (1 * 3) = 5
  expect(bottomAtom.get()).toBe(5);
  expect(log).toHaveBeenCalledTimes(0);

  // Update source: (2 * 2) + (2 * 3) = 10
  sourceAtom.set(2);

  const result = bottomAtom.get();

  expect(result).toBe(10);

  // Without proper diamond problem handling, log might be called multiple times
  // as the update propagates through both paths
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(10);
});

it('handles complex diamond dependencies correctly', () => {
  const log = vi.fn();

  // Base atom D
  const atomD = createAtom(1);

  // Level 1 - C depends on D
  const atomC = createAtom(() => atomD.get() * 2);

  // Level 2 - B depends on C and D
  const atomB = createAtom(() => atomC.get() + atomD.get());

  // Level 3 - A depends on B, C, and D
  const atomA = createAtom(() => atomB.get() + atomC.get() + atomD.get());

  atomA.subscribe(log);

  // Initial computation:
  // D = 1
  // C = D * 2 = 2
  // B = C + D = 3
  // A = B + C + D = 6
  expect(atomA.get()).toBe(6);
  expect(log).toHaveBeenCalledTimes(0);

  // Update base atom D
  atomD.set(2);

  // After update:
  // D = 2
  // C = D * 2 = 4
  // B = C + D = 6
  // A = B + C + D = 12
  expect(atomA.get()).toBe(12);

  // Should only trigger one update despite multiple dependency paths
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith(12);

  // Verify intermediate values
  expect(atomB.get()).toBe(6);
  expect(atomC.get()).toBe(4);
  expect(atomD.get()).toBe(2);
});

it('supports custom equality functions through compare option', () => {
  const log = vi.fn();

  const coordAtom = createAtom(
    { x: 0, y: 0 },
    {
      compare: (prev, next) => prev.x === next.x && prev.y === next.y
    }
  );

  coordAtom.subscribe(log);

  // Initial value
  expect(coordAtom.get()).toEqual({ x: 0, y: 0 });
  expect(log).not.toHaveBeenCalled();

  // Setting same values shouldn't trigger update
  coordAtom.set({ x: 0, y: 0 });
  expect(log).not.toHaveBeenCalled();

  // Different x value should trigger update
  coordAtom.set({ x: 1, y: 0 });
  expect(log).toHaveBeenCalledTimes(1);
  expect(log).toHaveBeenCalledWith({ x: 1, y: 0 });

  // Different y value should trigger update
  coordAtom.set({ x: 1, y: 2 });
  expect(log).toHaveBeenCalledTimes(2);
  expect(log).toHaveBeenLastCalledWith({ x: 1, y: 2 });

  // Setting same values should not trigger update
  coordAtom.set({ x: 1, y: 2 });
  expect(log).toHaveBeenCalledTimes(2);
});

it('uses Object.is as default equality function', () => {
  const log = vi.fn();
  const objAtom = createAtom({ value: 0 });

  objAtom.subscribe(log);

  // Initial value
  expect(objAtom.get()).toEqual({ value: 0 });
  expect(log).not.toHaveBeenCalled();

  // Setting with same shape but new object should trigger update
  objAtom.set({ value: 0 });
  expect(log).toHaveBeenCalledTimes(1);

  // Setting with same object reference shouldn't trigger update
  const obj = { value: 1 };
  objAtom.set(obj);
  expect(log).toHaveBeenCalledTimes(2);
  objAtom.set(obj);
  expect(log).toHaveBeenCalledTimes(2);
});

it('Atom-specific properties should not be exposed', () => {
  const atom = createAtom(0);

  // @ts-expect-error
  atom._subs;
  // @ts-expect-error
  atom._subsTail;
  // @ts-expect-error
  atom._snapshot;
  // @ts-expect-error
  atom._flags;
  // @ts-expect-error
  atom._deps;
  // @ts-expect-error
  atom._depsTail;

  const computed = createAtom(() => atom.get());

  // @ts-expect-error
  computed._subs;
  // @ts-expect-error
  computed._subsTail;
  // @ts-expect-error
  computed._snapshot;
  // @ts-expect-error
  computed._flags;
  // @ts-expect-error
  computed._deps;
  // @ts-expect-error
  computed._depsTail;

  const store = createStore({
    context: {},
    on: {}
  });

  // @ts-expect-error
  store._subs;
  // @ts-expect-error
  store._subsTail;
  // @ts-expect-error
  store._snapshot;
  // @ts-expect-error
  store._flags;
  // @ts-expect-error
  store._deps;
  // @ts-expect-error
  store._depsTail;
});

it('computed atoms can use their previous value in the getter', () => {
  const count = createAtom(1);
  const accumulated = createAtom<number>((prev) => count.get() + (prev ?? 0));

  expect(accumulated.get()).toBe(1); // 0 + 1 = 1

  count.set(2);
  expect(accumulated.get()).toBe(3); // 1 + 2 = 3

  count.set(3);
  expect(accumulated.get()).toBe(6); // 3 + 3 = 6
});

it('calls getters, comparators, and listeners without a `this` value', () => {
  const thisValues: unknown[] = [];
  const count = createAtom(1);
  const doubled = createAtom(
    function (this: unknown) {
      thisValues.push(this);
      return count.get() * 2;
    },
    {
      compare: function (this: unknown, a: number, b: number) {
        thisValues.push(this);
        return a === b;
      }
    }
  );

  doubled.subscribe(function (this: unknown) {
    thisValues.push(this);
  });
  count.set(2);

  // Getter (initial), then getter, comparator, and listener after `set`.
  expect(thisValues).toEqual([undefined, undefined, undefined, undefined]);
});

describe('reducer atoms', () => {
  it('updates from current state and sent event', () => {
    const counter = createReducerAtom(0, (state, event: number) =>
      Math.min(10, state + event)
    );

    counter.send(13);

    expect(counter.get()).toBe(10);
  });

  it('can receive arbitrary event values', () => {
    const value = createReducerAtom(
      '',
      (state, event: string | number) => state + event
    );

    value.send('x');
    value.send(1);

    expect(value.get()).toBe('x1');
  });

  it('notifies subscribers when the reducer changes state', () => {
    const counter = createReducerAtom(
      0,
      (state, event: number) => state + event
    );
    const listener = vi.fn();

    counter.subscribe(listener);
    counter.send(1);
    counter.send(0);
    counter.send(2);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenNthCalledWith(1, 1);
    expect(listener).toHaveBeenNthCalledWith(2, 3);
  });

  it('can be used by derived atoms', () => {
    const counter = createReducerAtom(
      0,
      (state, event: number) => state + event
    );
    const doubled = createAtom(() => counter.get() * 2);

    expect(doubled.get()).toBe(0);

    counter.send(2);

    expect(doubled.get()).toBe(4);
  });

  it('does not track atom reads inside the reducer', () => {
    const multiplier = createAtom(2);
    const counter = createReducerAtom(
      1,
      (state, event: number) => state + event * multiplier.get()
    );
    const listener = vi.fn();

    counter.subscribe(listener);
    counter.send(3);
    multiplier.set(10);

    expect(counter.get()).toBe(7);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('async atoms', () => {
  it.each(['done', 'error'] as const)(
    'should recompute after a dependency changes following %s settlement',
    async (status) => {
      const count = createAtom(1);
      const error = new Error('initial failure');
      const atom = createAsyncAtom(async () => {
        const value = count.get();
        if (status === 'error' && value === 1) {
          throw error;
        }
        return value * 2;
      });
      const selected = createAtom(() => {
        const state = atom.get();
        return state.status === 'done' ? state.data : state.status;
      });
      const observer = vi.fn();
      const subscription = selected.subscribe(observer);

      await Promise.resolve();
      expect(atom.get()).toEqual(
        status === 'done' ? { status, data: 2 } : { status, error }
      );
      observer.mockClear();

      count.set(2);
      expect(atom.get()).toEqual({ status: 'pending' });
      await Promise.resolve();

      expect(atom.get()).toEqual({ status: 'done', data: 4 });
      expect(observer.mock.calls).toEqual([['pending'], [4]]);
      subscription.unsubscribe();
    }
  );

  it('should recompute lazily after a settled dependency changes', async () => {
    const count = createAtom(1);
    const getter = vi.fn(async () => count.get() * 2);
    const atom = createAsyncAtom(getter);

    expect(getter).not.toHaveBeenCalled();
    expect(atom.get()).toEqual({ status: 'pending' });
    await Promise.resolve();
    expect(atom.get()).toEqual({ status: 'done', data: 2 });

    count.set(2);
    expect(getter).toHaveBeenCalledTimes(1);
    expect(atom.get()).toEqual({ status: 'pending' });
    await Promise.resolve();
    expect(atom.get()).toEqual({ status: 'done', data: 4 });
    expect(getter).toHaveBeenCalledTimes(2);
  });

  it('should retain dependencies when the async comparator suppresses a result', async () => {
    const count = createAtom(1);
    const atom = createAsyncAtom(async () => count.get() % 2, {
      compare: (previous, next) =>
        next.status === 'pending' ||
        (previous.status === 'done' &&
          next.status === 'done' &&
          previous.data === next.data)
    });
    const observer = vi.fn();
    const subscription = atom.subscribe(observer);

    await Promise.resolve();
    expect(atom.get()).toEqual({ status: 'done', data: 1 });
    observer.mockClear();

    count.set(3);
    await Promise.resolve();
    expect(observer).not.toHaveBeenCalled();

    count.set(4);
    await Promise.resolve();
    expect(atom.get()).toEqual({ status: 'done', data: 0 });
    expect(observer).toHaveBeenCalledExactlyOnceWith({
      status: 'done',
      data: 0
    });
    subscription.unsubscribe();
  });

  it('async atoms should work (fulfilled)', async () => {
    const atom = createAsyncAtom(async () => 'hello');

    expect(atom.get()).toEqual({ status: 'pending' });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(atom.get()).toEqual({ status: 'done', data: 'hello' });
  });

  it('async atoms should work (rejected)', async () => {
    const atom = createAsyncAtom(async () => {
      throw new Error('test');
    });

    expect(atom.get()).toEqual({ status: 'pending' });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(atom.get()).toEqual({
      status: 'error',
      error: expect.any(Error)
    });
  });

  it('should only call getValue once for multiple concurrent reads', async () => {
    let getValueCallCount = 0;
    const RESOLVED_VALUE = 'test-value';

    const myAsyncAtom = createAsyncAtom(async () => {
      getValueCallCount++;
      return RESOLVED_VALUE;
    });

    // Initial reads should show pending status
    expect(myAsyncAtom.get()).toEqual({ status: 'pending' });
    expect(myAsyncAtom.get()).toEqual({ status: 'pending' });

    // Let the promise resolve
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Both reads should now show the resolved value
    expect(myAsyncAtom.get()).toEqual({
      status: 'done',
      data: RESOLVED_VALUE
    });
    expect(myAsyncAtom.get()).toEqual({
      status: 'done',
      data: RESOLVED_VALUE
    });

    // getValue should have only been called once
    expect(getValueCallCount).toBe(1);

    // Additional reads after resolution should still use cached value
    expect(myAsyncAtom.get()).toEqual({
      status: 'done',
      data: RESOLVED_VALUE
    });
    expect(getValueCallCount).toBe(1);
  });

  it('should only call getValue once even when error occurs', async () => {
    let getValueCallCount = 0;
    const ERROR_MESSAGE = 'test error';

    const myAsyncAtom = createAsyncAtom(async () => {
      getValueCallCount++;
      throw new Error(ERROR_MESSAGE);
    });

    // Initial reads should show pending status
    expect(myAsyncAtom.get()).toEqual({ status: 'pending' });
    expect(myAsyncAtom.get()).toEqual({ status: 'pending' });

    // Let the promise reject
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Both reads should now show the error
    expect(myAsyncAtom.get()).toEqual({
      status: 'error',
      error: expect.any(Error)
    });
    expect(myAsyncAtom.get()).toEqual({
      status: 'error',
      error: expect.any(Error)
    });

    // getValue should have only been called once
    expect(getValueCallCount).toBe(1);

    // Additional reads after rejection should still use cached error
    expect(myAsyncAtom.get()).toEqual({
      status: 'error',
      error: expect.any(Error)
    });
    expect(getValueCallCount).toBe(1);
  });

  it('async atoms should not have a .set() method', () => {
    const atom = createAsyncAtom(async () => 'hello');

    expect('set' in atom).toBe(false);
  });

  it('should pass an abort signal to async atoms', () => {
    const atom = createAsyncAtom(async ({ signal }) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      return 'hello';
    });

    expect(atom.get()).toEqual({ status: 'pending' });
  });

  it('should abort and ignore stale async atom results', async () => {
    const count = createAtom(1);
    const signals: AbortSignal[] = [];
    const resolvers: Array<(value: number) => void> = [];
    const atom = createAsyncAtom(({ signal }) => {
      const currentCount = count.get();
      signals.push(signal);

      return new Promise<number>((resolve) => {
        resolvers.push(resolve);
      }).then(() => currentCount);
    });

    expect(atom.get()).toEqual({ status: 'pending' });

    count.set(2);
    expect(atom.get()).toEqual({ status: 'pending' });
    expect(signals[0].aborted).toBe(true);

    resolvers[0](1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(atom.get()).toEqual({ status: 'pending' });

    resolvers[1](2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(atom.get()).toEqual({ status: 'done', data: 2 });
  });

  it('should ignore stale async atom errors', async () => {
    const count = createAtom(1);
    const rejectors: Array<(error: unknown) => void> = [];
    const resolvers: Array<(value: number) => void> = [];
    const atom = createAsyncAtom(({ signal }) => {
      const currentCount = count.get();

      return new Promise<number>((resolve, reject) => {
        resolvers.push(resolve);
        rejectors.push(reject);
      }).then(() => {
        if (signal.aborted) {
          throw new Error('aborted');
        }
        return currentCount;
      });
    });

    expect(atom.get()).toEqual({ status: 'pending' });

    count.set(2);
    expect(atom.get()).toEqual({ status: 'pending' });

    rejectors[0](new Error('stale'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(atom.get()).toEqual({ status: 'pending' });

    resolvers[1](2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(atom.get()).toEqual({ status: 'done', data: 2 });
  });

  it('should notify subscribers when async operation completes successfully', async () => {
    const log = vi.fn();
    const atom = createAsyncAtom(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 'test-value';
    });

    atom.subscribe(log);

    expect(atom.get()).toEqual({ status: 'pending' });
    expect(log).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({ status: 'done', data: 'test-value' });
    expect(atom.get()).toEqual({ status: 'done', data: 'test-value' });
  });

  it('should notify subscribers when async operation fails', async () => {
    const log = vi.fn();
    const error = new Error('test error');
    const atom = createAsyncAtom(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw error;
    });

    atom.subscribe(log);

    expect(atom.get()).toEqual({ status: 'pending' });
    expect(log).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith({ status: 'error', error });
    expect(atom.get()).toEqual({ status: 'error', error });
  });

  it('should notify multiple subscribers when async operation completes', async () => {
    const log1 = vi.fn();
    const log2 = vi.fn();
    const atom = createAsyncAtom(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return 'multi-test';
    });

    atom.subscribe(log1);
    atom.subscribe(log2);

    expect(atom.get()).toEqual({ status: 'pending' });
    expect(log1).not.toHaveBeenCalled();
    expect(log2).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(log1).toHaveBeenCalledTimes(1);
    expect(log1).toHaveBeenCalledWith({ status: 'done', data: 'multi-test' });
    expect(log2).toHaveBeenCalledTimes(1);
    expect(log2).toHaveBeenCalledWith({ status: 'done', data: 'multi-test' });
  });

  it('subscribe callback should not track dependencies from .get() calls', () => {
    const items = createAtom<number[]>([]);
    const ids = createAtom(() => Array.from(items.get()).sort().join(','));
    const log = vi.fn();

    ids.subscribe(() => {
      void items.get();
      log();
    });

    items.set([1]);
    items.set([1]);
    items.set([1, 2]);
    items.set([1, 2]);

    expect(log).toHaveBeenCalledTimes(2);
  });

  it('subscribe callback should not track deps on non-computed atoms', () => {
    const ids = createAtom('');
    const items = createAtom<number[]>([]);
    items.subscribe((value) => ids.set(Array.from(value).sort().join(',')));
    const log = vi.fn();

    ids.subscribe(() => {
      void items.get();
      log();
    });

    items.set([1]);
    items.set([1]);
    items.set([1, 2]);
    items.set([1, 2]);

    expect(log).toHaveBeenCalledTimes(2);
  });
});

it('does not grow the dirty-check stack when a shared getter keeps throwing', async () => {
  vi.resetModules();
  const { createAtom } = await import('../src/index.ts');
  const leaf = createAtom(0);
  const projection = createAtom(() => leaf.get());
  let fail = false;
  const middle = createAtom(() => {
    const value = projection.get();
    if (fail) {
      throw new Error('middle');
    }
    return value;
  });
  const left = createAtom(() => middle.get());
  const right = createAtom(() => middle.get());
  left.get();
  right.get();
  fail = true;

  // Detect a write to a stack slot that only a leaked cursor reaches.
  const slot = '4';
  let reached = false;
  Object.defineProperty(Array.prototype, slot, {
    configurable: true,
    set(this: unknown[], value: unknown) {
      reached = true;
      Object.defineProperty(this, slot, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
      });
    }
  });
  try {
    for (let i = 1; i <= 8; i++) {
      leaf.set(i);
      expect(() => left.get()).toThrow('middle');
    }
  } finally {
    delete (Array.prototype as any)[slot];
  }
  expect(reached).toBe(false);
});
