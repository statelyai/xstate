import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createStore } from '../src/index.ts';
import { z } from 'zod';
import { undoRedo } from '../src/undo.ts';
import { StoreValidationError, validateSchemas } from '../src/validate.ts';
import {
  persist,
  createJSONStorage,
  clearStorage,
  flushStorage,
  rehydrateStore,
  isHydrated,
  type StateStorage
} from '../src/persist.ts';

// Mock localStorage
describe('persistence lifecycle regressions', () => {
  it.each([0, 100])(
    'preserves an eligible snapshot when a nested event is filtered (throttle %i)',
    async (throttle) => {
      const storage = createMockStorage();
      const store = createStore({
        context: { value: 0 },
        on: {
          outer: () => ({ value: 1 }),
          inner: () => ({ value: 2 })
        }
      }).with(
        persist({
          name: 'filtered-nested',
          storage,
          throttle,
          filter: (event) => event.type === 'outer'
        })
      );
      store.subscribe((snapshot) => {
        if (snapshot.context.value === 1) store.trigger.inner();
      });
      store.trigger.outer();
      expect(store.getSnapshot().context.value).toBe(2);
      await flushStorage(store);
      expect(
        JSON.parse(storage.getItem('filtered-nested') as string).context.value
      ).toBe(1);
    }
  );

  it('orders new async writes after a queued clear', async () => {
    const operations: string[] = [];
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(
      persist({
        name: 'counter',
        storage: {
          getItem: () => null,
          setItem: async (_key, value) => {
            operations.push(`write ${JSON.parse(value).context.count}`);
          },
          removeItem: async () => {
            operations.push('clear');
          }
        }
      })
    );

    store.trigger.inc();
    const cleared = clearStorage(store);
    store.trigger.inc();
    await cleared;
    await flushStorage(store);
    expect(operations).toEqual(['write 1', 'clear', 'write 2']);
  });

  it('waits for writes queued by onDone callbacks', async () => {
    const written: number[] = [];
    let store: any;
    store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(
      persist({
        name: 'counter',
        storage: {
          getItem: () => null,
          setItem: async (_key, value) => {
            await Promise.resolve();
            written.push(JSON.parse(value).context.count);
          },
          removeItem: () => {}
        },
        onDone: (context) => {
          if (context.count === 1) store.trigger.inc();
        }
      })
    );

    store.trigger.inc();
    await flushStorage(store);
    expect(written).toEqual([1, 2]);
  });

  it('restarts event history after clearStorage', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(persist({ name: 'counter', storage, strategy: 'event' }));

    store.trigger.inc();
    clearStorage(store);
    store.trigger.inc();

    const stored = JSON.parse(storage.getItem('counter') as string);
    expect(stored.events).toHaveLength(1);
    expect(stored.checkpoint).toEqual({ count: 1 });

    const restored = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(persist({ name: 'counter', storage, strategy: 'event' }));
    expect(restored.getSnapshot().context.count).toBe(2);
  });

  it('preserves restarted history through rehydration and repeated clears', async () => {
    const storage = createMockStorage();
    const makeStore = () =>
      createStore({
        context: { count: 0 },
        on: { inc: (context) => ({ count: context.count + 1 }) }
      }).with(persist({ name: 'counter', storage, strategy: 'event' }));
    const store = makeStore();
    store.trigger.inc();
    clearStorage(store);
    store.trigger.inc();
    await rehydrateStore(store);
    store.trigger.inc();

    let stored = JSON.parse(storage.getItem('counter') as string);
    expect(stored.events).toEqual([{ type: 'inc' }, { type: 'inc' }]);
    expect(stored.checkpoint).toEqual({ count: 1 });
    expect(makeStore().getSnapshot().context.count).toBe(3);

    clearStorage(store);
    clearStorage(store);
    store.trigger.inc();
    stored = JSON.parse(storage.getItem('counter') as string);
    expect(stored.events).toEqual([{ type: 'inc' }]);
    expect(stored.checkpoint).toEqual({ count: 3 });
    expect(makeStore().getSnapshot().context.count).toBe(4);
  });

  it('does not restore old history when a subscriber clears storage', async () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(persist({ name: 'counter', storage, strategy: 'event' }));
    store.trigger.inc();
    const subscription = store.subscribe(() => clearStorage(store));
    store.trigger.inc();
    subscription.unsubscribe();
    await flushStorage(store);
    expect(storage.getItem('counter')).toBeNull();

    store.trigger.inc();
    const stored = JSON.parse(storage.getItem('counter') as string);
    expect(stored.events).toEqual([{ type: 'inc' }]);
    expect(stored.checkpoint).toEqual({ count: 2 });
  });

  it.each(['effect', 'subscriber'] as const)(
    'keeps nested events in the new history after clearing (%s)',
    async (nestedFrom) => {
      const storage = createMockStorage();
      const makeStore = () =>
        createStore({
          context: { count: 0 },
          on: {
            inc: (context) => ({ count: context.count + 1 }),
            outer: (context, _event, enqueue) => {
              if (nestedFrom === 'effect') {
                enqueue.effect(({ trigger }) => trigger.inc());
              }
              return { count: context.count + 1 };
            }
          }
        }).with(persist({ name: 'counter', storage, strategy: 'event' }));
      const store = makeStore();
      store.trigger.inc();
      clearStorage(store);
      store.subscribe((snapshot) => {
        if (nestedFrom === 'subscriber' && snapshot.context.count === 2) {
          store.trigger.inc();
        }
      });
      store.trigger.outer();
      await flushStorage(store);

      const stored = JSON.parse(storage.getItem('counter') as string);
      expect(stored.events).toEqual([{ type: 'outer' }, { type: 'inc' }]);
      expect(stored.checkpoint).toEqual({ count: 1 });
      expect(makeStore().getSnapshot().context.count).toBe(3);
    }
  );

  it.each(['can', 'transition'] as const)(
    'preserves cleared event history across %s evaluations',
    (evaluation) => {
      const storage = createMockStorage();
      const makeStore = () =>
        createStore({
          context: { count: 0 },
          on: { inc: (context) => ({ count: context.count + 1 }) }
        }).with(persist({ name: 'counter', storage, strategy: 'event' }));
      const store = makeStore();

      store.trigger.inc();
      clearStorage(store);
      if (evaluation === 'can') {
        expect(store.can.inc()).toBe(true);
      } else {
        store.transition(store.getSnapshot(), { type: 'inc' });
      }
      expect(store.getSnapshot().context.count).toBe(1);
      expect(storage.getItem('counter')).toBeNull();
      store.trigger.inc();

      const stored = JSON.parse(storage.getItem('counter') as string);
      expect(stored.events).toEqual([{ type: 'inc' }]);
      expect(stored.checkpoint).toEqual({ count: 1 });
      expect(makeStore().getSnapshot().context.count).toBe(2);
    }
  );

  it.each(['skipHydration', 'async'] as const)(
    'preserves events sent after clearing before hydration (%s)',
    async (hydration) => {
      const syncStorage = createMockStorage();
      const storage =
        hydration === 'async'
          ? {
              ...syncStorage,
              getItem: async (name: string) => syncStorage.getItem(name)
            }
          : syncStorage;
      const definition = {
        context: { count: 0 },
        on: {
          inc: (context: { count: number }) => ({ count: context.count + 1 })
        }
      };
      const store = createStore(definition).with(
        persist({
          name: 'counter',
          storage,
          strategy: 'event',
          skipHydration: hydration === 'skipHydration'
        })
      );

      expect(isHydrated(store)).toBe(false);
      await clearStorage(store);
      store.trigger.inc();
      store.trigger.inc();
      expect(store.getSnapshot().context.count).toBe(2);
      expect(syncStorage.getItem('counter')).toBeNull();
      await rehydrateStore(store);
      expect(isHydrated(store)).toBe(true);
      store.trigger.inc();
      await flushStorage(store);

      const stored = JSON.parse(syncStorage.getItem('counter') as string);
      expect(stored.events).toEqual([{ type: 'inc' }]);
      expect(stored.checkpoint).toEqual({ count: 2 });
      const restored = createStore(definition).with(
        persist({ name: 'counter', storage, strategy: 'event' })
      );
      await rehydrateStore(restored);
      expect(restored.getSnapshot().context.count).toBe(3);
    }
  );

  it.each(['snapshot', 'event'] as const)(
    'reports a rejected initial async read (%s)',
    async (strategy) => {
      const error = new Error('read failed');
      const rejected = Promise.reject(error);
      // Keep the unfixed implementation from leaking rejection into other tests.
      void rejected.catch(() => {});
      const onError = vi.fn();
      createStore({ context: {}, on: {} }).with(
        persist({
          name: 'counter',
          strategy,
          onError,
          storage: {
            getItem: () => rejected,
            setItem: vi.fn(),
            removeItem: vi.fn()
          }
        })
      );
      await Promise.resolve();
      expect(onError).toHaveBeenCalledExactlyOnceWith(error);
    }
  );

  it('applies pick once when flushing a throttled update', () => {
    const storage = createMockStorage();
    const pick = vi.fn((context: { count: number }) => ({
      count: context.count + 1
    }));
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(persist({ name: 'counter', storage, throttle: 100, pick }));

    store.trigger.inc();
    flushStorage(store);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.getItem('counter') as string).context).toEqual({
      count: 2
    });
  });

  it.each(['snapshot', 'event'] as const)(
    'preserves updates triggered by onDone during a throttled flush (%s)',
    (strategy) => {
      const storage = createMockStorage();
      let firstWrite = true;
      const store = createStore({
        context: { count: 0 },
        on: { inc: (context) => ({ count: context.count + 1 }) }
      }).with(
        persist({
          name: 'counter',
          storage,
          strategy,
          throttle: 100,
          onDone: () => {
            if (firstWrite) {
              firstWrite = false;
              store.trigger.inc();
            }
          }
        })
      );

      store.trigger.inc();
      flushStorage(store);
      flushStorage(store);
      const saved = JSON.parse(storage.getItem('counter') as string);
      expect(
        strategy === 'event' ? saved.events.length : saved.context.count
      ).toBe(2);
    }
  );

  it.each(['snapshot', 'event'] as const)(
    'cancels buffered writes when storage is cleared (%s)',
    (strategy) => {
      vi.useFakeTimers();
      try {
        const storage = createMockStorage();
        const store = createStore({
          context: { count: 0 },
          on: { inc: (context) => ({ count: context.count + 1 }) }
        }).with(persist({ name: 'counter', strategy, storage, throttle: 100 }));

        store.trigger.inc();
        expect(clearStorage(store)).toBeUndefined();
        vi.advanceTimersByTime(100);
        flushStorage(store);
        expect(storage.getItem('counter')).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('removes storage after an in-flight async write finishes', async () => {
    let completeWrite!: () => void;
    let saved: string | null = null;
    const removeItem = vi.fn(() => {
      saved = null;
    });
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(
      persist({
        name: 'counter',
        storage: {
          getItem: () => null,
          setItem: (_key, value) =>
            new Promise<void>((resolve) => {
              completeWrite = () => {
                saved = value;
                resolve();
              };
            }),
          removeItem
        }
      })
    );

    store.trigger.inc();
    const cleared = clearStorage(store);
    expect(removeItem).not.toHaveBeenCalled();
    completeWrite();
    await cleared;
    expect(removeItem).toHaveBeenCalledExactlyOnceWith('counter');
    expect(saved).toBeNull();
  });
});

function createMockStorage(): StateStorage {
  const data: Record<string, string> = {};
  return {
    getItem: (name: string) => data[name] ?? null,
    setItem: (name: string, value: string) => {
      data[name] = value;
    },
    removeItem: (name: string) => {
      delete data[name];
    }
  };
}

function createAsyncMockStorage(): StateStorage {
  const data: Record<string, string> = {};
  return {
    getItem: async (name: string) => data[name] ?? null,
    setItem: async (name: string, value: string) => {
      data[name] = value;
    },
    removeItem: async (name: string) => {
      delete data[name];
    }
  };
}

describe('persist', () => {
  it('should persist context to storage after each event', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    store.trigger.inc();

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.context).toEqual({ count: 1 });
    expect(stored.version).toBe(0);
  });

  it('should restore context from storage on creation', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 42 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    expect(store.getSnapshot().context.count).toBe(42);
  });

  it('should set _persist.hydrated to true on sync hydration', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    expect(isHydrated(store)).toBe(true);
  });

  it('should set _persist.hydrated to true when storage is empty', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    expect(isHydrated(store)).toBe(true);
  });

  it('should preserve _persist metadata across transitions', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    store.trigger.inc();
    expect(isHydrated(store)).toBe(true);
  });
});

describe('persist - pick', () => {
  it('should only persist selected fields', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0, secret: 'do-not-persist' },
      on: {
        inc: (ctx) => ({ ...ctx, count: ctx.count + 1 })
      }
    }).with(
      persist({
        name: 'test',
        storage,
        pick: (ctx) => ({ count: ctx.count })
      })
    );

    store.trigger.inc();

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.context).toEqual({ count: 1 });
    expect(stored.context.secret).toBeUndefined();
  });

  it('should merge picked data with full context on restore', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 42 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0, name: 'Ada' },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        pick: (ctx) => ({ count: ctx.count })
      })
    );

    expect(store.getSnapshot().context).toEqual({ count: 42, name: 'Ada' });
  });
});

describe('persist - version + migrate', () => {
  it('should migrate persisted state when version differs', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 10 },
        version: 1
      })
    );

    const store = createStore({
      context: { count: 0, label: 'default' },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        version: 2,
        migrate: (persisted, version) => {
          if (version === 1) {
            return { ...persisted, label: 'migrated' };
          }
          return persisted;
        }
      })
    );

    expect(store.getSnapshot().context.count).toBe(10);
    expect(store.getSnapshot().context.label).toBe('migrated');
  });

  it('should migrate with string versions', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 10 },
        version: '1.0.0'
      })
    );

    const store = createStore({
      context: { count: 0, label: 'default' },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        version: '2.0.0',
        migrate: (persisted, version) => {
          if (version === '1.0.0') {
            return { ...persisted, label: 'migrated' };
          }
          return persisted;
        }
      })
    );

    expect(store.getSnapshot().context.count).toBe(10);
    expect(store.getSnapshot().context.label).toBe('migrated');
  });

  it('should not migrate when version matches', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 5 },
        version: 2
      })
    );

    const migrateFn = vi.fn((ctx) => ctx);

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        version: 2,
        migrate: migrateFn
      })
    );

    expect(migrateFn).not.toHaveBeenCalled();
    expect(store.getSnapshot().context.count).toBe(5);
  });
});

describe('persist - merge', () => {
  it('should use custom merge strategy', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 42, items: ['a'] },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0, items: ['b', 'c'] as string[] },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        merge: (persisted, current) => ({
          ...current,
          ...persisted,
          items: [...current.items, ...(persisted.items ?? [])]
        })
      })
    );

    expect(store.getSnapshot().context.count).toBe(42);
    expect(store.getSnapshot().context.items).toEqual(['b', 'c', 'a']);
  });
});

describe('persist - serialize / deserialize', () => {
  it('should use custom serializer and deserializer', () => {
    const storage = createMockStorage();
    const prefix = 'CUSTOM:';

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        serialize: (value) => prefix + JSON.stringify(value),
        deserialize: (str) => JSON.parse(str.slice(prefix.length))
      })
    );

    store.trigger.inc();

    expect((storage.getItem('test') as string).startsWith(prefix)).toBe(true);

    // Verify roundtrip: create new store from same storage
    const store2 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        serialize: (value) => prefix + JSON.stringify(value),
        deserialize: (str) => JSON.parse(str.slice(prefix.length))
      })
    );

    expect(store2.getSnapshot().context.count).toBe(1);
  });
});

describe('persist - throttle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should batch writes with throttle', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, throttle: 100 }));

    store.trigger.inc(); // count = 1
    store.trigger.inc(); // count = 2
    store.trigger.inc(); // count = 3

    // Not yet written
    expect(storage.getItem('test')).toBeNull();

    vi.advanceTimersByTime(100);

    // Only last value written
    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.context.count).toBe(3);
  });

  it('should not write again if no events between throttle intervals', () => {
    const storage = createMockStorage();
    const onDone = vi.fn();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, throttle: 100, onDone }));

    store.trigger.inc();
    vi.advanceTimersByTime(100);

    expect(onDone).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);
    // No extra writes
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('persist - flushStorage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('should force immediate write of pending throttled context', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, throttle: 1000 }));

    store.trigger.inc();
    store.trigger.inc();

    expect(storage.getItem('test')).toBeNull();

    flushStorage(store);

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.context.count).toBe(2);
  });

  it('should throw when store has no persist extension', () => {
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    });

    expect(() => flushStorage(store)).toThrow(
      'flushStorage: store does not have a persist extension'
    );
  });

  it('should return a promise for async storage flushes', async () => {
    const storage = createAsyncMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, throttle: 1000 }));

    await rehydrateStore(store);

    store.trigger.inc();
    store.trigger.inc();

    await flushStorage(store);

    const stored = JSON.parse((await storage.getItem('test')) as string);
    expect(stored.context.count).toBe(2);
  });
});

describe('persist - onDone / onError', () => {
  it('should call onDone after successful write', () => {
    const storage = createMockStorage();
    const onDone = vi.fn();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, onDone }));

    store.trigger.inc();

    expect(onDone).toHaveBeenCalledWith({ count: 1 });
  });

  it('should call onDone with picked context when pick is used', () => {
    const storage = createMockStorage();
    const onDone = vi.fn();
    const store = createStore({
      context: { count: 0, secret: 'hidden' },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        onDone,
        pick: (ctx) => ({ count: ctx.count })
      })
    );

    store.trigger.inc();

    expect(onDone).toHaveBeenCalledWith({ count: 1 });
    expect(onDone).not.toHaveBeenCalledWith(
      expect.objectContaining({ secret: 'hidden' })
    );
  });

  it('should call onError on write failure', () => {
    const error = new Error('quota exceeded');
    const failStorage: StateStorage = {
      getItem: () => null,
      setItem: () => {
        throw error;
      },
      removeItem: () => {}
    };
    const onError = vi.fn();

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage: failStorage, onError }));

    store.trigger.inc();

    expect(onError).toHaveBeenCalledWith(error);
  });

  it('should call onError on read failure during hydration', () => {
    const failStorage: StateStorage = {
      getItem: () => {
        throw new Error('read failed');
      },
      setItem: () => {},
      removeItem: () => {}
    };
    const onError = vi.fn();

    createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage: failStorage, onError }));

    expect(onError).toHaveBeenCalled();
  });
});

describe('persist - filter', () => {
  it('should skip persisting when filter returns false', () => {
    const storage = createMockStorage();
    const onDone = vi.fn();
    const store = createStore({
      context: { count: 0, mouse: { x: 0, y: 0 } },
      on: {
        inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }),
        mousemove: (ctx, e: { x: number; y: number }) => ({
          ...ctx,
          mouse: { x: e.x, y: e.y }
        })
      }
    }).with(
      persist({
        name: 'test',
        storage,
        onDone,
        filter: (event) => event.type !== 'mousemove'
      })
    );

    store.trigger.mousemove({ x: 10, y: 20 });
    expect(onDone).not.toHaveBeenCalled();

    store.trigger.inc();
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('persist - skipHydration', () => {
  it('should not hydrate when skipHydration is true', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 99 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, skipHydration: true }));

    expect(store.getSnapshot().context.count).toBe(0);
    expect(isHydrated(store)).toBe(false);
  });
});

describe('persist - rehydrateStore', () => {
  it('should rehydrate from sync storage', async () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 99 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, skipHydration: true }));

    expect(store.getSnapshot().context.count).toBe(0);

    await rehydrateStore(store);

    expect(store.getSnapshot().context.count).toBe(99);
    expect(isHydrated(store)).toBe(true);
  });

  it('should rehydrate from async storage', async () => {
    const storage = createAsyncMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 77 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, skipHydration: true }));

    expect(store.getSnapshot().context.count).toBe(0);

    await rehydrateStore(store);

    expect(store.getSnapshot().context.count).toBe(77);
    expect(isHydrated(store)).toBe(true);
  });

  it('should merge with events sent before rehydration', async () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 10 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, skipHydration: true }));

    // Send events before rehydration
    store.trigger.inc(); // count = 1

    await rehydrateStore(store);

    // Default merge: persisted overwrites current, so count = 10
    expect(store.getSnapshot().context.count).toBe(10);
  });

  it('should handle empty storage gracefully', async () => {
    const storage = createMockStorage();

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, skipHydration: true }));

    await rehydrateStore(store);

    expect(store.getSnapshot().context.count).toBe(0);
    expect(isHydrated(store)).toBe(true);
  });

  it('should apply migration during rehydration', async () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 5 },
        version: 1
      })
    );

    const store = createStore({
      context: { count: 0, label: '' },
      on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        version: 2,
        skipHydration: true,
        migrate: (persisted, version) => {
          if (version === 1) {
            return { ...persisted, label: 'migrated' };
          }
          return persisted;
        }
      })
    );

    await rehydrateStore(store);

    expect(store.getSnapshot().context.count).toBe(5);
    expect(store.getSnapshot().context.label).toBe('migrated');
  });

  it('should throw when store has no persist extension', async () => {
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    });

    await expect(rehydrateStore(store)).rejects.toThrow(
      'rehydrateStore: store does not have a persist extension'
    );
  });
});

describe('persist - clearStorage', () => {
  it('should remove persisted data from storage', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    store.trigger.inc();
    expect(storage.getItem('test')).not.toBeNull();

    clearStorage(store);
    expect(storage.getItem('test')).toBeNull();
  });

  it('should throw when store has no persist extension', () => {
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    });

    expect(() => clearStorage(store)).toThrow(
      'clearStorage: store does not have a persist extension'
    );
  });

  it('should return a promise for async storage removals', async () => {
    const storage = createAsyncMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    store.trigger.inc();
    await Promise.resolve();

    await clearStorage(store);

    expect(await storage.getItem('test')).toBeNull();
  });
});

describe('persist - createJSONStorage', () => {
  it('should return noop storage when getStorage throws', () => {
    const storage = createJSONStorage(() => {
      throw new Error('no localStorage');
    });

    expect(storage.getItem('test')).toBeNull();
    expect(() => storage.setItem('test', 'value')).not.toThrow();
    expect(() => storage.removeItem('test')).not.toThrow();
  });

  it('should wrap a working storage adapter', () => {
    const mockStorage = createMockStorage();
    const storage = createJSONStorage(() => mockStorage);

    storage.setItem('foo', 'bar');
    expect(storage.getItem('foo')).toBe('bar');

    storage.removeItem('foo');
    expect(storage.getItem('foo')).toBeNull();
  });

  it('should preserve async storage semantics', async () => {
    const mockStorage = createAsyncMockStorage();
    const storage = createJSONStorage(() => mockStorage);

    await storage.setItem('foo', 'bar');
    expect(await storage.getItem('foo')).toBe('bar');

    await storage.removeItem('foo');
    expect(await storage.getItem('foo')).toBeNull();
  });
});

describe('persist - SSR-safe defaults', () => {
  it('should not require localStorage when using default storage', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'localStorage'
    );

    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('no localStorage');
      }
    });

    try {
      const store = createStore({
        context: { count: 0 },
        on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
      }).with(persist({ name: 'test' }));

      expect(isHydrated(store)).toBe(true);
      expect(() => store.trigger.inc()).not.toThrow();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', originalDescriptor);
      } else {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      }
    }
  });

  it('should detect persist rehydrate event collisions in development', () => {
    const storage = createMockStorage();

    expect(() =>
      createStore({
        context: { count: 0 },
        on: {
          ['__persist.rehydrate']: (ctx) => ctx
        }
      }).with(persist({ name: 'test', storage }))
    ).toThrow(
      'The "persist" store extension uses reserved event type(s): "__persist.rehydrate".'
    );
  });
});

describe('persist - async storage auto-detection', () => {
  it('should detect async storage and skip sync hydration', () => {
    const storage = createAsyncMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        context: { count: 50 },
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    // Should NOT have hydrated (async storage detected)
    expect(store.getSnapshot().context.count).toBe(0);
    expect(isHydrated(store)).toBe(false);
  });
});

describe('persist - composability', () => {
  it('should work with undoRedo extension', () => {
    // Import would be needed in real code but this tests the pattern
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage }));

    store.trigger.inc();
    store.trigger.inc();

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.context.count).toBe(2);
    expect(store.getSnapshot().context.count).toBe(2);
  });

  it('should persist and restore correctly across store instances', () => {
    const storage = createMockStorage();
    const config = {
      name: 'test' as const,
      storage
    };

    // Store 1: write
    const store1 = createStore({
      context: { count: 0, name: 'test' },
      on: {
        inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }),
        setName: (ctx, e: { name: string }) => ({ ...ctx, name: e.name })
      }
    }).with(persist(config));

    store1.trigger.inc();
    store1.trigger.inc();
    store1.trigger.setName({ name: 'updated' });

    // Store 2: read
    const store2 = createStore({
      context: { count: 0, name: 'test' },
      on: {
        inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }),
        setName: (ctx, e: { name: string }) => ({ ...ctx, name: e.name })
      }
    }).with(persist(config));

    expect(store2.getSnapshot().context.count).toBe(2);
    expect(store2.getSnapshot().context.name).toBe('updated');
  });
});

describe('persist - strategy: event', () => {
  it('should persist events to storage', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    store.trigger.inc();
    store.trigger.inc();

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.events).toHaveLength(2);
    expect(stored.events[0].type).toBe('inc');
    expect(stored.version).toBe(0);
  });

  it('should restore state by replaying events', () => {
    const storage = createMockStorage();

    // Store 1: produce events
    const store1 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    store1.trigger.inc();
    store1.trigger.inc();
    store1.trigger.inc();

    // Store 2: restore from events
    const store2 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    expect(store2.getSnapshot().context.count).toBe(3);
  });

  it('should restore state with event payloads', () => {
    const storage = createMockStorage();

    const store1 = createStore({
      context: { count: 0 },
      on: {
        inc: (ctx) => ({ count: ctx.count + 1 }),
        add: (ctx, e: { amount: number }) => ({ count: ctx.count + e.amount })
      }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    store1.trigger.inc();
    store1.trigger.add({ amount: 10 });

    const store2 = createStore({
      context: { count: 0 },
      on: {
        inc: (ctx) => ({ count: ctx.count + 1 }),
        add: (ctx, e: { amount: number }) => ({ count: ctx.count + e.amount })
      }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    expect(store2.getSnapshot().context.count).toBe(11);
  });

  it('should set _persist.hydrated to true on sync hydration', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    expect(isHydrated(store)).toBe(true);
  });

  it('should respect maxEvents option', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', maxEvents: 2 })
    );

    store.trigger.inc(); // 1
    store.trigger.inc(); // 2
    store.trigger.inc(); // 3

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.events).toHaveLength(2);
    expect(stored.checkpoint).toEqual({ count: 1 });

    // New store replays last 2 events from checkpoint, getting correct total
    const store2 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', maxEvents: 2 })
    );

    expect(store2.getSnapshot().context.count).toBe(3);
  });

  it('should not hydrate when skipHydration is true', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        events: [{ type: 'inc' }, { type: 'inc' }],
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', skipHydration: true })
    );

    expect(store.getSnapshot().context.count).toBe(0);
    expect(isHydrated(store)).toBe(false);
  });

  it('should rehydrate from async storage', async () => {
    const storage = createAsyncMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        events: [{ type: 'inc' }, { type: 'inc' }, { type: 'inc' }],
        version: 0
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', skipHydration: true })
    );

    expect(store.getSnapshot().context.count).toBe(0);

    await rehydrateStore(store);

    expect(store.getSnapshot().context.count).toBe(3);
    expect(isHydrated(store)).toBe(true);
  });

  describe('events sent before hydration', () => {
    const createCounter = (
      storage: StateStorage,
      options?: { maxEvents?: number; onError?: (error: unknown) => void }
    ) =>
      createStore({
        context: { count: 0 },
        on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
      }).with(
        persist({
          name: 'test',
          storage,
          strategy: 'event',
          skipHydration: true,
          ...options
        })
      );

    it.each([undefined, 1, 2])(
      'should be saved after hydrating from empty storage (maxEvents: %s)',
      async (maxEvents) => {
        const storage = createAsyncMockStorage();
        const store = createCounter(storage, { maxEvents });
        store.trigger.inc();
        store.trigger.inc();
        await rehydrateStore(store);
        store.trigger.inc();
        await flushStorage(store);
        expect(store.getSnapshot().context.count).toBe(3);

        const reloadedStore = createCounter(storage, { maxEvents });
        await rehydrateStore(reloadedStore);
        expect(reloadedStore.getSnapshot().context.count).toBe(3);
      }
    );

    it('should be saved when stored data cannot be read', async () => {
      const storage = createMockStorage();
      storage.setItem('test', 'invalid json');
      const onError = vi.fn();
      const store = createCounter(storage, { onError });
      store.trigger.inc();
      await rehydrateStore(store);
      expect(onError).toHaveBeenCalledTimes(1);
      store.trigger.inc();

      const reloadedStore = createCounter(storage);
      await rehydrateStore(reloadedStore);
      expect(reloadedStore.getSnapshot().context.count).toBe(2);
    });

    it('should be replaced by stored history', async () => {
      const storage = createMockStorage();
      const events = [{ type: 'inc' }, { type: 'inc' }, { type: 'inc' }];
      storage.setItem('test', JSON.stringify({ events, version: 0 }));
      const store = createCounter(storage);
      store.trigger.inc();
      await rehydrateStore(store);
      expect(store.getSnapshot().context.count).toBe(3);
      store.trigger.inc();

      const stored = JSON.parse(storage.getItem('test') as string);
      expect(stored.events).toHaveLength(4);
    });

    it('should not be saved again after clearStorage', async () => {
      const storage = createMockStorage();
      const store = createCounter(storage);
      store.trigger.inc();
      clearStorage(store);
      store.trigger.inc();
      await rehydrateStore(store);
      store.trigger.inc();

      const stored = JSON.parse(storage.getItem('test') as string);
      expect(stored.events).toEqual([{ type: 'inc' }]);
      expect(stored.checkpoint).toEqual({ count: 2 });
    });

    it.each(['event', 'snapshot'] as const)(
      'should stay undone after a reload (undoRedo strategy: %s)',
      async (strategy) => {
        const storage = createMockStorage();
        const makeStore = () =>
          createStore({
            context: { count: 0 },
            on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
          })
            .with(undoRedo({ strategy }))
            .with(
              persist({
                name: 'test',
                storage,
                strategy: 'event',
                skipHydration: true
              })
            );
        const store = makeStore();
        store.trigger.inc();
        await rehydrateStore(store);
        store.trigger.undo();
        expect(store.getSnapshot().context.count).toBe(0);

        const reloadedStore = makeStore();
        await rehydrateStore(reloadedStore);
        expect(reloadedStore.getSnapshot().context.count).toBe(0);
      }
    );

    it.each(['event', 'snapshot'] as const)(
      'keeps undo across startup truncation with %s history',
      async (strategy) => {
        const storage = createMockStorage();
        const makeStore = () =>
          createStore({
            context: { count: 0 },
            on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
          })
            .with(undoRedo({ strategy }))
            .with(
              persist({
                name: 'test',
                storage,
                strategy: 'event',
                skipHydration: true,
                maxEvents: 1
              })
            );
        const store = makeStore();
        store.trigger.inc();
        store.trigger.undo();
        await rehydrateStore(store);
        store.trigger.inc();
        const restored = makeStore();
        await rehydrateStore(restored);
        expect(restored.getSnapshot().context.count).toBe(1);
      }
    );

    describe.each(['event', 'snapshot'] as const)(
      'with undo and redo next to a checkpoint (undoRedo strategy: %s)',
      (strategy) => {
        const createLetters = (
          storage: StateStorage,
          options: { maxEvents?: number; onError?: (error: unknown) => void }
        ) =>
          createStore({
            context: { letters: '', big: null as bigint | null },
            on: {
              add: (ctx, event: { letter: string }) => ({
                ...ctx,
                letters: ctx.letters + event.letter
              }),
              setBig: (ctx) => ({ ...ctx, big: 1n })
            }
          })
            .with(undoRedo({ strategy }))
            .with(
              persist({ name: 'test', storage, strategy: 'event', ...options })
            );

        it('should not write the context for a redo without a step', () => {
          const storage = createMockStorage();
          const checkpoint = { letters: '', big: null };
          storage.setItem(
            'test',
            JSON.stringify({ events: [], checkpoint, version: 0 })
          );
          const onError = vi.fn();
          const store = createLetters(storage, { onError });
          store.trigger.setBig();
          store.trigger.redo();
          store.trigger.add({ letter: 'a' });
          expect(onError).not.toHaveBeenCalled();
          expect(createLetters(storage, {}).getSnapshot().context).toEqual({
            letters: 'a',
            big: 1n
          });
        });

        it('keeps a serializable checkpoint after clearStorage and a rejected redo', () => {
          const storage = createMockStorage();
          const onError = vi.fn();
          const store = createLetters(storage, { onError });
          clearStorage(store);
          store.trigger.setBig();
          store.trigger.redo();
          store.trigger.add({ letter: 'a' });
          expect(onError).not.toHaveBeenCalled();
          expect(createLetters(storage, {}).getSnapshot().context).toEqual({
            letters: 'a',
            big: 1n
          });
        });

        it('does not extend a checkpoint through a rejected redo', () => {
          const storage = createMockStorage();
          const onError = vi.fn();
          const store = createLetters(storage, { maxEvents: 3, onError });
          store.trigger.add({ letter: 'a' });
          store.trigger.setBig();
          store.trigger.redo();
          store.trigger.add({ letter: 'b' });
          expect(onError).not.toHaveBeenCalled();
          expect(
            createLetters(storage, { maxEvents: 3 }).getSnapshot().context
          ).toEqual({ letters: 'ab', big: 1n });
        });

        // a adds a letter, u is undo and r is redo
        it.each([
          ['aaau', 3],
          ['aauaa', 3],
          ['aaauaaa', 4],
          ['aaaura', 4],
          ['aaauura', 5]
        ])(
          'should restore the context after %s (maxEvents: %i)',
          (steps, maxEvents) => {
            const storage = createMockStorage();
            const store = createLetters(storage, { maxEvents });
            [...steps].forEach((step, i) => {
              if (step === 'u') store.trigger.undo();
              else if (step === 'r') store.trigger.redo();
              else store.trigger.add({ letter: String(i) });
              expect(
                createLetters(storage, { maxEvents }).getSnapshot().context
              ).toEqual(store.getSnapshot().context);
            });
          }
        );
      }
    );

    it('should be saved when context cannot be serialized', async () => {
      const storage = createMockStorage();
      const onError = vi.fn();
      const makeStore = () =>
        createStore({
          context: { count: 0, seed: 1n },
          on: { inc: (ctx) => ({ ...ctx, count: ctx.count + 1 }) }
        }).with(
          persist({
            name: 'test',
            storage,
            strategy: 'event',
            skipHydration: true,
            onError
          })
        );
      const store = makeStore();
      store.trigger.inc();
      await rehydrateStore(store);
      store.trigger.inc();
      expect(onError).not.toHaveBeenCalled();

      const reloadedStore = makeStore();
      await rehydrateStore(reloadedStore);
      expect(reloadedStore.getSnapshot().context).toEqual({
        count: 2,
        seed: 1n
      });
    });

    it.each([true, false])(
      'migrates events over a saved checkpoint when the context is compatible (%s)',
      (compatible) => {
        const storage = createMockStorage();
        const saved = JSON.stringify({
          checkpoint: compatible ? { total: 2 } : { count: 2 },
          events: [{ type: 'inc' }],
          version: compatible ? 1 : 0
        });
        storage.setItem('test', saved);
        const onError = vi.fn();
        const store = createStore({
          context: { total: 0 },
          on: { add: (ctx) => ({ total: ctx.total + 1 }) }
        }).with(
          persist({
            name: 'test',
            storage,
            strategy: 'event',
            version: 2,
            onError,
            migrate(events, version) {
              if (version === 0) throw new Error('Incompatible checkpoint');
              return events.map(() => ({ type: 'add' }));
            }
          })
        );
        expect(store.getSnapshot().context.total).toBe(compatible ? 3 : 0);
        expect(onError).toHaveBeenCalledTimes(compatible ? 0 : 1);
        expect(storage.getItem('test')).toBe(saved);
      }
    );

    it('migrates startup edits from count to total without an implicit checkpoint', async () => {
      const storage = createMockStorage();
      const store = createCounter(storage);
      store.trigger.inc();
      await rehydrateStore(store);
      store.trigger.inc();

      const saved = JSON.parse(storage.getItem('test') as string);
      expect(saved.checkpoint ?? null).toBeNull();
      expect(saved.events).toEqual([{ type: 'inc' }, { type: 'inc' }]);

      const upgradedStore = createStore({
        context: { total: 0 },
        on: { add: (ctx) => ({ total: ctx.total + 1 }) }
      }).with(
        persist({
          name: 'test',
          storage,
          strategy: 'event',
          version: 1,
          migrate: (events) => events.map(() => ({ type: 'add' }))
        })
      );
      expect(upgradedStore.getSnapshot().context).toEqual({ total: 2 });
    });
  });

  it('should continue accumulating events after rehydration', () => {
    const storage = createMockStorage();

    // Store 1
    const store1 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    store1.trigger.inc();
    store1.trigger.inc();

    // Store 2: restore then continue
    const store2 = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    expect(store2.getSnapshot().context.count).toBe(2);

    store2.trigger.inc();

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.events).toHaveLength(3);
    expect(store2.getSnapshot().context.count).toBe(3);
  });

  it('should migrate events when version differs', () => {
    const storage = createMockStorage();
    storage.setItem(
      'test',
      JSON.stringify({
        events: [{ type: 'increment' }, { type: 'increment' }],
        version: 1
      })
    );

    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage,
        strategy: 'event',
        version: 2,
        migrate: (events, _version) =>
          events.map((e: any) =>
            e.type === 'increment' ? { ...e, type: 'inc' } : e
          )
      })
    );

    expect(store.getSnapshot().context.count).toBe(2);
  });

  it('should work with clearStorage', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    store.trigger.inc();
    expect(storage.getItem('test')).not.toBeNull();

    clearStorage(store);
    expect(storage.getItem('test')).toBeNull();
  });

  it('should handle empty storage gracefully', () => {
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(persist({ name: 'test', storage, strategy: 'event' }));

    expect(store.getSnapshot().context.count).toBe(0);
    expect(isHydrated(store)).toBe(true);
  });

  it('should call onError on read failure during hydration', () => {
    const failStorage: StateStorage = {
      getItem: () => {
        throw new Error('read failed');
      },
      setItem: () => {},
      removeItem: () => {}
    };
    const onError = vi.fn();

    createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({
        name: 'test',
        storage: failStorage,
        strategy: 'event',
        onError
      })
    );

    expect(onError).toHaveBeenCalled();
  });

  it('should work with throttle', () => {
    vi.useFakeTimers();
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', throttle: 100 })
    );

    store.trigger.inc();
    store.trigger.inc();
    store.trigger.inc();

    expect(storage.getItem('test')).toBeNull();

    vi.advanceTimersByTime(100);

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.events).toHaveLength(3);
    vi.useRealTimers();
  });

  it('should work with flushStorage', () => {
    vi.useFakeTimers();
    const storage = createMockStorage();
    const store = createStore({
      context: { count: 0 },
      on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
    }).with(
      persist({ name: 'test', storage, strategy: 'event', throttle: 1000 })
    );

    store.trigger.inc();
    store.trigger.inc();

    expect(storage.getItem('test')).toBeNull();

    flushStorage(store);

    const stored = JSON.parse(storage.getItem('test') as string);
    expect(stored.events).toHaveLength(2);
    vi.useRealTimers();
  });
});

describe.each(['snapshot', 'event'] as const)(
  'persist committed %s writes',
  (strategy) => {
    it.each([
      [0, 'effect'],
      [100, 'effect'],
      [0, 'subscriber'],
      [100, 'subscriber']
    ] as const)(
      'persists nested events in commit order (throttle %i, %s)',
      async (throttle, nestedFrom) => {
        const storage = createMockStorage();
        const makeStore = () =>
          createStore({
            context: { value: 0 },
            on: {
              outer: (context, _event, enqueue) => {
                if (nestedFrom === 'effect') {
                  enqueue.effect(({ trigger }) => trigger.inner());
                }
                return { value: context.value * 10 + 1 };
              },
              inner: (context) => ({ value: context.value * 10 + 2 })
            }
          }).with(
            persist({
              name: 'nested',
              strategy,
              storage,
              throttle,
              ...(strategy === 'event' ? { maxEvents: 1 } : {})
            })
          );
        const store = makeStore();
        expect(store.can.outer()).toBe(true);
        store.transition(store.getSnapshot(), { type: 'outer' });
        await flushStorage(store);
        expect(storage.getItem('nested')).toBeNull();

        const subscription = store.subscribe((snapshot) => {
          if (nestedFrom === 'subscriber' && snapshot.context.value === 1) {
            store.trigger.inner();
          }
        });
        store.trigger.outer();
        subscription.unsubscribe();
        expect(store.getSnapshot().context.value).toBe(12);
        await flushStorage(store);
        const saved = JSON.parse(storage.getItem('nested') as string);
        if (strategy === 'snapshot') {
          expect(saved.context.value).toBe(12);
        } else {
          expect(saved.events).toEqual([{ type: 'inner' }]);
          expect(saved.checkpoint).toEqual({ value: 1 });
        }
        expect(makeStore().getSnapshot().context.value).toBe(12);

        await rehydrateStore(store);
        store.trigger.inner();
        await flushStorage(store);
        expect(makeStore().getSnapshot().context.value).toBe(122);
      }
    );

    it.each(['can', 'transition', 'validation'] as const)(
      'does not buffer %s evaluations',
      async (evaluation) => {
        vi.useFakeTimers();
        try {
          const storage = createMockStorage();
          const base = createStore({
            schemas: { context: z.object({ count: z.number().max(1) }) },
            context: { count: 0 },
            on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
          }).with(
            persist({
              name: 'committed',
              strategy,
              storage,
              throttle: 100,
              ...(strategy === 'event' ? { maxEvents: 1 } : {})
            })
          );
          const store =
            evaluation === 'validation' ? base.with(validateSchemas()) : base;
          store.trigger.inc();
          if (evaluation === 'can') {
            expect(store.can.inc()).toBe(true);
          } else if (evaluation === 'transition') {
            store.transition(store.getSnapshot(), { type: 'inc' });
          } else {
            expect(() => store.trigger.inc()).toThrow(StoreValidationError);
          }
          await vi.advanceTimersByTimeAsync(100);
          expect(store.getSnapshot().context.count).toBe(1);
          const saved = JSON.parse(storage.getItem('committed') as string);
          if (strategy === 'snapshot') expect(saved.context.count).toBe(1);
          else {
            expect(saved.events).toEqual([{ type: 'inc' }]);
            expect(saved.checkpoint).toBeNull();
          }
        } finally {
          vi.useRealTimers();
        }
      }
    );

    it('flushes throttled data after an already pending asynchronous write', async () => {
      vi.useFakeTimers();
      try {
        const writes: Array<{ value: string; resolve: () => void }> = [];
        const storage: StateStorage = {
          getItem: () => null,
          removeItem: () => {},
          setItem: (_name, value) =>
            new Promise<void>((resolve) => writes.push({ value, resolve }))
        };
        const store = createStore({
          context: { count: 0 },
          on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
        }).with(
          persist({ name: 'throttled', storage, strategy, throttle: 100 })
        );
        store.trigger.inc();
        await vi.advanceTimersByTimeAsync(100);
        store.trigger.inc();
        const flushed = flushStorage(store);
        expect(writes).toHaveLength(1);
        writes[0].resolve();
        await vi.advanceTimersByTimeAsync(0);
        expect(writes).toHaveLength(2);
        const saved = JSON.parse(writes[1].value);
        if (strategy === 'snapshot') expect(saved.context.count).toBe(2);
        else expect(saved.events).toHaveLength(2);
        writes[1].resolve();
        await flushed;
        await vi.advanceTimersByTimeAsync(100);
        expect(writes).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([false, true])(
      'orders asynchronous writes and recovers after failure: %s',
      async (failFirst) => {
        const writes: Array<{
          value: string;
          resolve: () => void;
          reject: (error: unknown) => void;
        }> = [];
        let saved: string | null = null;
        const onDone = vi.fn();
        const onError = vi.fn();
        const storage: StateStorage = {
          getItem: () => saved,
          removeItem: () => {},
          setItem: (_key, value) =>
            new Promise<void>((resolve, reject) => {
              writes.push({
                value,
                resolve: () => {
                  saved = value;
                  resolve();
                },
                reject
              });
            })
        };
        const store = createStore({
          context: { count: 0 },
          on: { inc: (ctx) => ({ count: ctx.count + 1 }) }
        }).with(
          persist({ name: 'ordered', strategy, storage, onDone, onError })
        );
        store.trigger.inc();
        store.trigger.inc();
        // A fast second write cannot overtake the first: it has not started yet.
        expect(writes).toHaveLength(1);
        const flushed = flushStorage(store);
        expect(flushed).toBeInstanceOf(Promise);
        const completed = vi.fn();
        void Promise.resolve(flushed).then(completed);
        if (failFirst) writes[0].reject(new Error('write failed'));
        else writes[0].resolve();
        await vi.waitFor(() => expect(writes).toHaveLength(2));
        expect(completed).not.toHaveBeenCalled();
        writes[1].resolve();
        await flushed;
        const value = JSON.parse(saved!);
        if (strategy === 'snapshot') expect(value.context.count).toBe(2);
        else expect(value.events).toHaveLength(2);
        expect(onError).toHaveBeenCalledTimes(failFirst ? 1 : 0);
        expect(onDone).toHaveBeenCalledTimes(failFirst ? 1 : 2);
      }
    );
  }
);
