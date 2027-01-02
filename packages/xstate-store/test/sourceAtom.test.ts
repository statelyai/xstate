import {
  createAsyncAtom,
  createAtom,
  createSourceAtom,
  createStore
} from '../src/index.ts';

function externalSource<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  const cleanup = vi.fn();
  const subscribe = vi.fn((notify: () => void) => {
    listeners.add(notify);
    return {
      unsubscribe() {
        listeners.delete(notify);
        cleanup();
      }
    };
  });
  const getSnapshot = vi.fn(() => value);
  return {
    atom: createSourceAtom({ getSnapshot, subscribe }),
    subscribe,
    cleanup,
    getSnapshot,
    listeners,
    set(next: T) {
      value = next;
      for (const listener of listeners) {
        listener();
      }
    }
  };
}

it('samples lazily without subscribing and exposes a readonly atom', () => {
  const getSnapshot = vi.fn(() => 42);
  const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
  const atom = createSourceAtom({ getSnapshot, subscribe });
  expect(getSnapshot).not.toHaveBeenCalled();
  expect(atom.get()).toBe(42);
  expect(subscribe).not.toHaveBeenCalled();
  expect('set' in atom).toBe(false);
  if (false) {
    // @ts-expect-error Source atoms cannot be written to.
    atom.set(10);
  }
});

it('refreshes unobserved source reads', () => {
  const source = externalSource(1);
  expect(source.atom.get()).toBe(1);
  source.set(2);
  expect(source.atom.get()).toBe(2);
  expect(source.subscribe).not.toHaveBeenCalled();
});

it('does not mix old and new values when reading a source refreshes it', () => {
  const dark = externalSource(false);
  const theme = createAtom(() => (dark.atom.get() ? 'dark' : 'light'));
  const label = createAtom(() => `${theme.get()} ${dark.atom.get()}`);
  expect(theme.get()).toBe('light');

  dark.set(true);

  expect(label.get()).toBe('dark true');
  expect(label.get()).toBe('dark true');
});

it('retries a getter that throws on a mix of old and new values', () => {
  const user = externalSource<{ name: string } | null>(null);
  const isLoggedIn = createAtom(() => user.atom.get() !== null);
  const name = createAtom(() => {
    const loggedIn = isLoggedIn.get();
    if ((user.atom.get() !== null) !== loggedIn) {
      throw new Error('mixed');
    }
    return user.atom.get()?.name ?? 'nobody';
  });
  expect(isLoggedIn.get()).toBe(false);

  user.set({ name: 'Ann' });

  expect(name.get()).toBe('Ann');
});

it('subscribes to sources that are only read after another source refreshed', () => {
  const online = externalSource(false);
  const user = externalSource('Ann');
  const profile = createAtom(() =>
    online.atom.get() ? user.atom.get() : 'nobody'
  );
  const label = createAtom(() => `${profile.get()} ${online.atom.get()}`);
  expect(profile.get()).toBe('nobody');
  online.set(true);

  const log = vi.fn();
  label.subscribe(log);
  expect(user.listeners.size).toBe(1);
  user.set('Bob');

  expect(log.mock.calls).toEqual([['Bob true']]);
});

it('updates a derived atom when a source refreshes without changing its other dependency', () => {
  const source = externalSource(3);
  const offset = createAtom(1);
  const sum = createAtom(() => offset.get() + source.atom.get());
  const total = createAtom(() => source.atom.get() + sum.get());
  expect(total.get()).toBe(7);

  source.set(0);
  offset.set(4);

  expect(total.get()).toBe(4);
});

it('notifies every subscriber when a source refreshes during an update', () => {
  const source = externalSource(5);
  const isOpen = createAtom(false);
  const doubled = createAtom(() => source.atom.get() * 2);
  const label = createAtom(() => (isOpen.get() ? source.atom.get() : 0));
  expect(doubled.get()).toBe(10);
  const first = vi.fn();
  const second = vi.fn();
  label.subscribe(first);
  label.subscribe(second);
  source.set(4);

  isOpen.set(true);

  expect(first.mock.calls).toEqual([[4]]);
  expect(second.mock.calls).toEqual([[4]]);
});

it('notifies subscribers of a source without a listener when a derived read refreshes it', () => {
  let value = 1;
  const source = createSourceAtom({
    getSnapshot: () => value,
    subscribe: () => {
      throw new Error('unavailable');
    }
  });
  const isOpen = createAtom(false);
  const label = createAtom(() => (isOpen.get() ? source.get() : 0));
  const log = vi.fn();
  const subscription = label.subscribe(log);
  expect(() => isOpen.set(true)).toThrow('unavailable');
  expect(log.mock.calls).toEqual([[1]]);

  value = 2;
  const doubled = createAtom(() => source.get() * 2);
  expect(() => doubled.get()).toThrow('unavailable');

  expect(log.mock.calls).toEqual([[1], [2]]);
  subscription.unsubscribe();
});

it('updates a dependency that was checked before a source refreshed', () => {
  const source = externalSource(3);
  const offset = createAtom(1);
  const scaled = createAtom(() => source.atom.get() * 10);
  const sum = createAtom(() => offset.get() + source.atom.get());
  const pair = createAtom(() => `${scaled.get()} ${sum.get()}`);
  const label = createAtom(() => `Values: ${pair.get()}`);
  expect(label.get()).toBe('Values: 30 4');

  source.set(0);
  offset.set(4);

  expect(label.get()).toBe('Values: 0 4');
});

it('does not run a getter again when a source refreshes without changing its dependencies', () => {
  const source = externalSource(3);
  const offset = createAtom(1);
  const sum = createAtom(() => offset.get() + source.atom.get());
  const total = createAtom<number>((prev) => (prev ?? 0) + sum.get());
  expect(total.get()).toBe(4);

  source.set(0);
  offset.set(4);

  expect(total.get()).toBe(4);
});

it('does not restart an async getter when a source refreshes without changing what it read', () => {
  const source = externalSource(1);
  const isEnabled = createAtom(() => source.atom.get() > 0);
  const signals: AbortSignal[] = [];
  const request = createAsyncAtom(async ({ signal }) => {
    const result = [isEnabled.get(), source.atom.get()];
    signals.push(signal);
    return result;
  });
  expect(isEnabled.get()).toBe(true);
  source.set(2);

  request.get();

  expect(signals.map((signal) => signal.aborted)).toEqual([false]);
});

it('notifies subscribers of a refreshed source when the getter that read it throws', () => {
  let value = 1;
  let isAvailable = false;
  const source = createSourceAtom({
    getSnapshot: () => value,
    subscribe: () => {
      if (!isAvailable) {
        throw new Error('unavailable');
      }
      return () => {};
    }
  });
  const isOpen = createAtom(false);
  const label = createAtom(() => (isOpen.get() ? source.get() : 0));
  const log = vi.fn();
  const subscription = label.subscribe(log);
  expect(() => isOpen.set(true)).toThrow('unavailable');

  value = 2;
  isAvailable = true;
  const failing = createAtom(() => {
    source.get();
    throw new Error('getter');
  });
  expect(() => failing.get()).toThrow('getter');

  expect(log.mock.calls).toEqual([[1], [2]]);
  subscription.unsubscribe();
});

it('reads what a listener changed when a source refreshes', () => {
  let value = 1;
  let isAvailable = false;
  const source = createSourceAtom({
    getSnapshot: () => value,
    subscribe: () => {
      if (!isAvailable) {
        throw new Error('unavailable');
      }
      return () => {};
    }
  });
  const isOpen = createAtom(false);
  const copy = createAtom(1);
  const label = createAtom(() => (isOpen.get() ? source.get() : 0));
  const subscription = label.subscribe((next) => copy.set(next));
  expect(() => isOpen.set(true)).toThrow('unavailable');

  value = 2;
  isAvailable = true;
  const pair = createAtom(() => `${source.get()} ${copy.get()}`);

  expect(pair.get()).toBe('2 2');
  subscription.unsubscribe();
});

it('finishes when a listener changes a dependency on every refresh', () => {
  let value = 0;
  let isAvailable = false;
  const clock = createSourceAtom({
    getSnapshot: () => ++value,
    subscribe: () => {
      if (!isAvailable) {
        throw new Error('unavailable');
      }
      return () => {};
    }
  });
  const isOpen = createAtom(false);
  const count = createAtom(0);
  const label = createAtom(() => (isOpen.get() ? clock.get() : 0));
  const listener = vi.fn(() => count.set((prev) => prev + 1));
  const subscription = label.subscribe(listener);
  expect(() => isOpen.set(true)).toThrow('unavailable');
  listener.mockClear();

  const pair = createAtom(() => [count.get(), clock.get()]);
  expect(() => pair.get()).toThrow('unavailable');

  expect(listener.mock.calls.length).toBeLessThan(5);
  isAvailable = true;
  subscription.unsubscribe();
});

it('reads again after a source failed while another source refreshed', () => {
  const source = externalSource(1);
  let isAvailable = false;
  const fallback = createSourceAtom({
    getSnapshot: () => {
      if (!isAvailable) {
        throw new Error('unavailable');
      }
      return 2;
    },
    subscribe: () => () => {}
  });
  const tick = createAtom(0);
  const derived = createAtom(() =>
    source.atom.get() === 1 ? 1 : fallback.get()
  );
  const label = createAtom(
    () => `${tick.get()} ${derived.get()} ${source.atom.get()}`
  );
  expect(label.get()).toBe('0 1 1');

  source.set(2);
  tick.set(1);
  expect(() => label.get()).toThrow('unavailable');
  isAvailable = true;

  expect(label.get()).toBe('1 2 2');
});

it('finishes reading a source that is different every time', () => {
  let value = 0;
  const clock = createSourceAtom({
    getSnapshot: () => ++value,
    subscribe: () => () => {}
  });
  const seconds = createAtom(() => clock.get());
  const label = createAtom(() => seconds.get() - clock.get());
  seconds.get();

  expect(label.get()).toBe(0);
});

it('reads many changed sources without exhausting the call stack', () => {
  let value = 1;
  const pairs = Array.from({ length: 20_000 }, () => {
    const source = createSourceAtom({
      getSnapshot: () => value,
      subscribe: () => () => {}
    });
    return [createAtom(() => source.get()), source];
  });
  pairs.forEach(([cached]) => cached.get());
  value = 2;

  // Every run finds one more outdated atom, so it has to run again.
  let index = 0;
  const last = createAtom(() => {
    const [cached, source] = pairs[index];
    index = Math.min(index + 1, pairs.length - 1);
    return [cached.get(), source.get()];
  });

  expect(last.get()).toEqual([2, 2]);
  expect(index).toBe(pairs.length - 1);
});

it('does not activate through unobserved derived reads', () => {
  const source = externalSource(1);
  const derived = createAtom(() => source.atom.get() * 2);
  expect(derived.get()).toBe(2);
  expect(source.subscribe).not.toHaveBeenCalled();
  const subscription = derived.subscribe(vi.fn());
  expect(source.subscribe).toHaveBeenCalledTimes(1);
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('shares a listener across direct, transitive, and diamond consumers', () => {
  const source = externalSource(1);
  const left = createAtom(() => source.atom.get() + 1);
  const right = createAtom(() => source.atom.get() * 2);
  const combined = createAtom(() => left.get() + right.get());
  const observer = vi.fn();
  const indirect = combined.subscribe(observer);
  const direct = source.atom.subscribe(vi.fn());
  expect(source.subscribe).toHaveBeenCalledTimes(1);
  source.set(2);
  expect(observer.mock.calls).toEqual([[7]]);
  indirect.unsubscribe();
  expect(source.cleanup).not.toHaveBeenCalled();
  direct.unsubscribe();
  direct.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('drops conditional dependencies and reconnects when selected again', () => {
  const selected = createAtom(true);
  const source = externalSource(1);
  const derived = createAtom(() => (selected.get() ? source.atom.get() : 0));
  const observer = vi.fn();
  const subscription = derived.subscribe(observer);
  selected.set(false);
  expect(source.cleanup).toHaveBeenCalledTimes(1);
  source.set(2);
  selected.set(true);
  expect(source.subscribe).toHaveBeenCalledTimes(2);
  expect(observer.mock.calls).toEqual([[0], [2]]);
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(2);
});

it('retains a shared source while its observed path moves between branches', () => {
  const selected = createAtom(true);
  const source = externalSource(1);
  const left = createAtom(() => source.atom.get() + 1);
  const right = createAtom(() => source.atom.get() + 2);
  const derived = createAtom(() => (selected.get() ? left.get() : right.get()));
  const subscription = derived.subscribe(vi.fn());
  selected.set(false);
  expect(derived.get()).toBe(3);
  expect(source.subscribe).toHaveBeenCalledTimes(1);
  expect(source.cleanup).not.toHaveBeenCalled();
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('refreshes on remount and ignores callbacks from prior subscriptions', () => {
  const source = externalSource(1);
  const derived = createAtom(() => source.atom.get() * 2);
  const first = derived.subscribe(vi.fn());
  const oldNotify = [...source.listeners][0];
  first.unsubscribe();
  source.set(2);
  const observer = vi.fn();
  const second = derived.subscribe(observer);
  expect(derived.get()).toBe(4);
  const reads = source.getSnapshot.mock.calls.length;
  oldNotify();
  expect(source.getSnapshot).toHaveBeenCalledTimes(reads);
  expect(observer).not.toHaveBeenCalled();
  source.set(3);
  expect(observer.mock.calls).toEqual([[6]]);
  second.unsubscribe();
});

it('reads after registration, including synchronous notifications', () => {
  let value = 0;
  const cleanup = vi.fn();
  const atom = createSourceAtom({
    getSnapshot: () => value,
    subscribe(notify) {
      value = 1;
      notify();
      value = 2;
      notify();
      return { unsubscribe: cleanup };
    }
  });
  const derived = createAtom(() => atom.get() * 2);
  const observer = vi.fn();
  const subscription = derived.subscribe(observer);
  expect(derived.get()).toBe(4);
  expect(observer.mock.calls).toEqual([[4]]);
  subscription.unsubscribe();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('uses comparison to suppress unchanged snapshots', () => {
  let value = { count: 1 };
  let notify = () => {};
  const atom = createSourceAtom(
    {
      getSnapshot: () => value,
      subscribe(listener) {
        notify = listener;
        return { unsubscribe() {} };
      }
    },
    { compare: (previous, next) => previous.count === next.count }
  );
  const observer = vi.fn();
  const subscription = atom.subscribe(observer);
  value = { count: 1 };
  notify();
  expect(observer).not.toHaveBeenCalled();
  value = { count: 2 };
  notify();
  expect(observer.mock.calls).toEqual([[{ count: 2 }]]);
  subscription.unsubscribe();
});

it('works through store selections', () => {
  const source = externalSource(1);
  const store = createStore({ context: { count: 2 }, on: {} });
  const selected = store.select((context) => context.count + source.atom.get());
  const observer = vi.fn();
  const subscription = selected.subscribe(observer);
  expect(source.subscribe).toHaveBeenCalledTimes(1);
  source.set(3);
  expect(observer.mock.calls).toEqual([[5]]);
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('does not track reads inside external snapshot or registration callbacks', () => {
  const unrelated = createAtom(1);
  const subscribe = vi.fn(() => {
    unrelated.get();
    return { unsubscribe() {} };
  });
  const getSnapshot = vi.fn(() => unrelated.get());
  const atom = createSourceAtom({ getSnapshot, subscribe });
  const observer = vi.fn();
  const subscription = atom.subscribe(observer);
  unrelated.set(2);
  expect(atom.get()).toBe(1);
  expect(observer).not.toHaveBeenCalled();
  subscription.unsubscribe();
});

it('rolls back failed activation and can retry', () => {
  const error = new Error('registration failed');
  let fail = true;
  const cleanup = vi.fn();
  const subscribe = vi.fn(() => {
    if (fail) {
      throw error;
    }
    return { unsubscribe: cleanup };
  });
  const atom = createSourceAtom({ getSnapshot: () => 1, subscribe });
  expect(() => atom.subscribe(vi.fn())).toThrow(error);
  fail = false;
  const subscription = atom.subscribe(vi.fn());
  expect(subscribe).toHaveBeenCalledTimes(2);
  subscription.unsubscribe();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('cleans up if the post-registration snapshot throws', () => {
  let registered = false;
  const cleanup = vi.fn();
  const error = new Error('snapshot failed');
  const atom = createSourceAtom({
    getSnapshot() {
      if (registered) {
        throw error;
      }
      return 1;
    },
    subscribe() {
      registered = true;
      return { unsubscribe: cleanup };
    }
  });
  expect(() => atom.subscribe(vi.fn())).toThrow(error);
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('does not leak subscriptions when a derived getter throws', () => {
  const source = externalSource(1);
  const derived = createAtom(() => {
    source.atom.get();
    throw new Error('getter failed');
  });
  expect(() => derived.subscribe(vi.fn())).toThrow('getter failed');
  expect(source.subscribe).not.toHaveBeenCalled();
  const subscription = source.atom.subscribe(vi.fn());
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('settles other resource cleanups even when one throws', () => {
  const error = new Error('cleanup failed');
  const first = createSourceAtom({
    getSnapshot: () => 1,
    subscribe: () => ({
      unsubscribe() {
        throw error;
      }
    })
  });
  const source = externalSource(2);
  const combined = createAtom(() => first.get() + source.atom.get());
  const subscription = combined.subscribe(vi.fn());
  expect(() => subscription.unsubscribe()).toThrow(error);
  expect(source.cleanup).toHaveBeenCalledTimes(1);
  subscription.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(1);
});

it('invalidates late callbacks before cleanup runs, including undefined values', () => {
  let value: number | undefined = 1;
  let notify = () => {};
  const getSnapshot = vi.fn(() => value);
  const atom = createSourceAtom({
    getSnapshot,
    subscribe(listener) {
      notify = listener;
      return {
        unsubscribe() {
          value = 3;
          listener();
        }
      };
    }
  });
  const observer = vi.fn();
  const subscription = atom.subscribe(observer);
  value = undefined;
  notify();
  expect(observer.mock.calls).toEqual([[undefined]]);
  const reads = getSnapshot.mock.calls.length;
  subscription.unsubscribe();
  expect(getSnapshot).toHaveBeenCalledTimes(reads);
  notify();
  expect(getSnapshot).toHaveBeenCalledTimes(reads);
  expect(atom.get()).toBe(3);
});

it('handles function-valued snapshots without invoking them', () => {
  const first = vi.fn(() => 1);
  const second = vi.fn(() => 2);
  const source = externalSource(first);
  const observer = vi.fn();
  const subscription = source.atom.subscribe(observer);
  source.set(second);
  expect(source.atom.get()).toBe(second);
  expect(observer.mock.calls).toEqual([[second]]);
  expect(first).not.toHaveBeenCalled();
  expect(second).not.toHaveBeenCalled();
  subscription.unsubscribe();
});

it('reconciles dependencies changed by the post-registration snapshot', () => {
  let value = false;
  const first = createSourceAtom({
    getSnapshot: () => value,
    subscribe() {
      value = true;
      return { unsubscribe() {} };
    }
  });
  const source = externalSource(1);
  const derived = createAtom(() => (first.get() ? 0 : source.atom.get()));
  const subscription = derived.subscribe(vi.fn());
  expect(derived.get()).toBe(0);
  expect(source.subscribe).not.toHaveBeenCalled();
  subscription.unsubscribe();
});

it('can unsubscribe inside a notification and later reconnect', () => {
  const source = externalSource(1);
  const firstObserver = vi.fn(() => first.unsubscribe());
  const first = source.atom.subscribe(firstObserver);
  source.set(2);
  expect(source.cleanup).toHaveBeenCalledTimes(1);
  const secondObserver = vi.fn();
  const second = source.atom.subscribe(secondObserver);
  source.set(3);
  expect(firstObserver).toHaveBeenCalledTimes(1);
  expect(secondObserver.mock.calls).toEqual([[3]]);
  second.unsubscribe();
  expect(source.cleanup).toHaveBeenCalledTimes(2);
});

it('activates a source introduced into an existing subscription', async () => {
  vi.resetModules();
  const { createAtom, createSourceAtom } = await import('../src/index.ts');
  const selected = createAtom(false);
  let source: ReturnType<typeof createSourceAtom<number>>;
  const derived = createAtom(() => (selected.get() ? source.get() : 0));
  const observer = vi.fn();
  const subscription = derived.subscribe(observer);
  const cleanup = vi.fn();
  const subscribe = vi.fn(() => ({ unsubscribe: cleanup }));
  source = createSourceAtom({ getSnapshot: () => 42, subscribe });
  selected.set(true);
  expect(observer.mock.calls).toEqual([[42]]);
  expect(subscribe).toHaveBeenCalledTimes(1);
  subscription.unsubscribe();
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it('activates a source first created by a subscribed getter during a write', async () => {
  vi.resetModules();
  const { createAtom, createSourceAtom } = await import('../src/index.ts');
  const enabled = createAtom(false);
  let value = 42;
  let listener: (() => void) | undefined;
  let source: ReturnType<typeof createSourceAtom<number>> | undefined;
  const derived = createAtom(() => {
    if (!enabled.get()) {
      return 0;
    }
    source ??= createSourceAtom({
      getSnapshot: () => value,
      subscribe: (fn) => {
        listener = fn;
        return () => (listener = undefined);
      }
    });
    return source.get();
  });
  const observer = vi.fn();
  derived.subscribe(observer);
  enabled.set(true);
  expect(listener).toBeDefined();
  value = 55;
  listener?.();
  expect(observer.mock.calls).toEqual([[42], [55]]);
  expect(derived.get()).toBe(55);
});

it('activates a source first created by a getter during subscribe', async () => {
  vi.resetModules();
  const { createAtom, createSourceAtom } = await import('../src/index.ts');
  const subscribe = vi.fn(() => () => {});
  const derived = createAtom(() =>
    createSourceAtom({ getSnapshot: () => 1, subscribe }).get()
  );
  derived.subscribe(vi.fn());
  expect(subscribe).toHaveBeenCalledTimes(1);
});

it('does not start a first source that an observer subscribes to and releases during a write', async () => {
  vi.resetModules();
  const { createAtom, createSourceAtom } = await import('../src/index.ts');
  const count = createAtom(0);
  const cleanup = vi.fn();
  const subscribe = vi.fn(() => cleanup);
  count.subscribe(() => {
    const source = createSourceAtom({ getSnapshot: () => 1, subscribe });
    source.subscribe(vi.fn()).unsubscribe();
  });
  count.set(1);
  expect(subscribe).not.toHaveBeenCalled();
  expect(cleanup).not.toHaveBeenCalled();
});

it('preserves the subscription receiver when unsubscribing', () => {
  const unsubscribe = vi.fn(function (this: { closed: boolean }) {
    this.closed = true;
  });
  const external = { closed: false, unsubscribe };
  const source = createSourceAtom({
    getSnapshot: () => 1,
    subscribe: () => external
  });
  const consumer = source.subscribe(vi.fn());
  consumer.unsubscribe();
  consumer.unsubscribe();
  expect(external.closed).toBe(true);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('normalizes either adapter result to an object-only public subscription', () => {
  let mounts = 0;
  const cleanup = vi.fn();
  const source = createSourceAtom({
    getSnapshot: () => 1,
    subscribe() {
      return ++mounts === 1 ? cleanup : { unsubscribe: cleanup };
    }
  });
  const derived = createAtom(() => source.get() * 2);
  for (let i = 0; i < 2; i++) {
    const consumer = derived.subscribe(vi.fn());
    expect(typeof consumer).toBe('object');
    expect(typeof consumer.unsubscribe).toBe('function');
    consumer.unsubscribe();
    consumer.unsubscribe();
    expect(cleanup).toHaveBeenCalledTimes(i + 1);
  }
});

it('runs function cleanup when post-registration snapshot reading fails', () => {
  let registered = false;
  const cleanup = vi.fn();
  const source = createSourceAtom({
    getSnapshot() {
      if (registered) {
        throw new Error('snapshot failed');
      }
      return 1;
    },
    subscribe() {
      registered = true;
      return cleanup;
    }
  });
  expect(() => source.subscribe(vi.fn())).toThrow('snapshot failed');
  expect(cleanup).toHaveBeenCalledTimes(1);
});

it.each(['registration', 'refresh'] as const)(
  'retries failed %s on a later operation while a derived consumer stays live',
  (failure) => {
    const enabled = createAtom(false);
    const tick = createAtom(0);
    const error = new Error('activation failed');
    let fail = true;
    let registered = false;
    let value = 1;
    let notify = () => {};
    const cleanup = vi.fn(() => {
      registered = false;
    });
    const subscribe = vi.fn((listener: () => void) => {
      if (failure === 'registration' && fail) {
        throw error;
      }
      registered = true;
      notify = listener;
      return cleanup;
    });
    const source = createSourceAtom({
      getSnapshot() {
        if (failure === 'refresh' && fail && registered) {
          throw error;
        }
        return value;
      },
      subscribe
    });
    const derived = createAtom(() => {
      tick.get();
      return enabled.get() ? source.get() : 0;
    });
    const observer = vi.fn();
    const consumer = derived.subscribe(observer);
    try {
      expect(() => enabled.set(true)).toThrow(error);
      expect(subscribe).toHaveBeenCalledTimes(1);
      fail = false;
      tick.set(1);
      expect(subscribe).toHaveBeenCalledTimes(2);
      value = 2;
      notify();
      expect(observer).toHaveBeenLastCalledWith(2);
    } finally {
      fail = false;
      consumer.unsubscribe();
    }
  }
);

it.each(['cachedRead', 'unsubscribedWrite'] as const)(
  'retries failed source activation on a %s',
  (trigger) => {
    const enabled = createAtom(false);
    const unrelated = createAtom(0);
    const error = new Error('activation failed');
    let fail = true;
    let value = 1;
    let notify = () => {};
    const subscribe = vi.fn((listener: () => void) => {
      if (fail) {
        throw error;
      }
      notify = listener;
      return () => {};
    });
    const source = createSourceAtom({
      getSnapshot: () => value,
      subscribe
    });
    const derived = createAtom(() => (enabled.get() ? source.get() : 0));
    const observer = vi.fn();
    const consumer = derived.subscribe(observer);
    try {
      expect(() => enabled.set(true)).toThrow(error);
      expect(subscribe).toHaveBeenCalledTimes(1);
      fail = false;
      if (trigger === 'cachedRead') {
        expect(derived.get()).toBe(1);
      } else {
        unrelated.set(1);
      }
      expect(subscribe).toHaveBeenCalledTimes(2);
      value = 2;
      notify();
      expect(observer).toHaveBeenLastCalledWith(2);
    } finally {
      fail = false;
      consumer.unsubscribe();
    }
  }
);

it('reports source activation errors after async fulfillment instead of rejecting the notification promise', async () => {
  let resolve!: (value: number) => void;
  const promise = new Promise<number>((done) => {
    resolve = done;
  });
  const rejections: unknown[] = [];
  // Capture a discarded rejection deterministically without leaking it to the
  // test runner's process-wide unhandled-rejection handler.
  vi.spyOn(promise, 'then').mockImplementation((...args) => {
    const result = Promise.prototype.then.apply(promise, args);
    let handled = false;
    const catchError = result.catch.bind(result);
    void catchError((error) => {
      if (!handled) {
        rejections.push(error);
      }
    });
    vi.spyOn(result, 'catch').mockImplementation((handler) => {
      handled = true;
      return catchError(handler);
    });
    return result;
  });
  const asyncAtom = createAsyncAtom(() => promise);
  const error = new Error('source activation failed');
  const source = createSourceAtom({
    getSnapshot: () => 1,
    subscribe() {
      throw error;
    }
  });
  const derived = createAtom(() => {
    const state = asyncAtom.get();
    return state.status === 'done' ? source.get() : 0;
  });
  const consumer = derived.subscribe(vi.fn());
  try {
    resolve(42);
    await new Promise((done) => setTimeout(done, 0));
    expect(asyncAtom.get()).toEqual({ status: 'error', error });
    expect(rejections).toEqual([]);
  } finally {
    consumer.unsubscribe();
  }
});

it.each(['observer', 'comparison'] as const)(
  'retains async errors when %s also fails during error delivery',
  async (failure) => {
    const error = new Error('delivery failed');
    const atom = createAsyncAtom(() => Promise.resolve(42), {
      compare: (previous, next) => {
        if (failure === 'comparison' && next.status !== 'pending') {
          throw error;
        }
        return Object.is(previous, next);
      }
    });
    const consumer = atom.subscribe((state) => {
      if (failure === 'observer' && state.status !== 'pending') {
        throw error;
      }
    });
    try {
      await new Promise((done) => setTimeout(done, 0));
      expect(atom.get()).toEqual({ status: 'error', error });
    } finally {
      consumer.unsubscribe();
    }
  }
);
