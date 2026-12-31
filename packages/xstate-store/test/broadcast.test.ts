import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../src/index.ts';
import {
  clearStorage,
  createBroadcastStorage,
  persist,
  flushStorage,
  rehydrateStore,
  subscribeToBroadcastStorage,
  type StateStorage
} from '../src/persist.ts';

type Listener = (event: { data: unknown }) => void;

const channels = new Map<string, Set<MockBroadcastChannel>>();

class MockBroadcastChannel {
  public listeners = new Set<Listener>();

  constructor(public name: string) {
    let entries = channels.get(name);
    if (!entries) {
      entries = new Set();
      channels.set(name, entries);
    }
    entries.add(this);
  }

  postMessage(data: unknown) {
    const entries = channels.get(this.name);
    if (!entries) {
      return;
    }

    for (const channel of entries) {
      if (channel === this) {
        continue;
      }

      for (const listener of channel.listeners) {
        listener({ data });
      }
    }
  }

  addEventListener(_type: 'message', listener: Listener) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: 'message', listener: Listener) {
    this.listeners.delete(listener);
  }

  close() {
    channels.get(this.name)?.delete(this);
    this.listeners.clear();
  }
}

function createMemoryStorage(): StateStorage {
  const data: Record<string, string> = {};

  return {
    getItem: (name) => data[name] ?? null,
    setItem: (name, value) => {
      data[name] = value;
    },
    removeItem: (name) => {
      delete data[name];
    }
  };
}

function createCounterStore(storage: StateStorage) {
  return createStore({
    context: { count: 0 },
    on: {
      inc: (context) => ({ count: context.count + 1 })
    }
  }).with(persist({ name: 'counter', storage }));
}

function waitForMicrotask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

describe('broadcast storage', () => {
  beforeEach(() => {
    channels.clear();
    (globalThis as any).BroadcastChannel = MockBroadcastChannel;
  });

  afterEach(() => {
    channels.clear();
    delete (globalThis as any).BroadcastChannel;
  });

  it('broadcasts queued persisted writes only after each async write completes', async () => {
    const completions: Array<() => void> = [];
    let saved: string | null = null;
    const baseStorage: StateStorage = {
      getItem: () => saved,
      removeItem: () => {},
      setItem: (_name, value) =>
        new Promise<void>((resolve) => {
          completions.push(() => {
            saved = value;
            resolve();
          });
        })
    };
    const storage = createBroadcastStorage(baseStorage);
    const receiver = new MockBroadcastChannel('xstate-store');
    const counts: number[] = [];
    receiver.addEventListener('message', () => {
      counts.push(JSON.parse(saved!).context.count);
    });
    const store = createCounterStore(storage);
    store.trigger.inc();
    store.trigger.inc();
    expect(completions).toHaveLength(1);
    expect(counts).toEqual([]);
    const flushed = flushStorage(store);
    completions[0]();
    await waitForMicrotask();
    expect(counts).toEqual([1]);
    expect(completions).toHaveLength(2);
    completions[1]();
    await flushed;
    expect(counts).toEqual([1, 2]);
  });

  it('broadcasts writes to other storage adapters on the same channel', () => {
    const baseStorage = createMemoryStorage();
    const storage = createBroadcastStorage(baseStorage);
    const receiver = new MockBroadcastChannel('xstate-store');
    const messages: unknown[] = [];

    receiver.addEventListener('message', (event) => {
      messages.push(event.data);
    });

    storage.setItem('counter', JSON.stringify({ context: { count: 1 } }));

    expect(messages).toEqual([
      { type: 'xstate-store-update', name: 'counter' }
    ]);
  });

  it('rehydrates subscribed stores when another tab writes persisted state', async () => {
    const baseStorage = createMemoryStorage();
    const storage1 = createBroadcastStorage(baseStorage);
    const storage2 = createBroadcastStorage(baseStorage);
    const store1 = createCounterStore(storage1);
    const store2 = createCounterStore(storage2);
    const unsubscribe = subscribeToBroadcastStorage(store2);

    store1.trigger.inc();
    await waitForMicrotask();

    expect(store1.getSnapshot().context.count).toBe(1);
    expect(store2.getSnapshot().context.count).toBe(1);

    unsubscribe();
  });

  it('clears values that another tab set to undefined', async () => {
    const baseStorage = createMemoryStorage();
    const createSessionStore = () =>
      createStore({
        context: { user: undefined as string | undefined },
        on: {
          login: (_, event: { user: string }) => ({ user: event.user }),
          logout: () => ({ user: undefined })
        }
      }).with(
        persist({
          name: 'session',
          storage: createBroadcastStorage(baseStorage)
        })
      );
    const store1 = createSessionStore();
    const store2 = createSessionStore();
    const unsubscribe = subscribeToBroadcastStorage(store2);

    store1.trigger.login({ user: 'Ada' });
    await waitForMicrotask();
    expect(store2.getSnapshot().context.user).toBe('Ada');

    store1.trigger.logout();
    await waitForMicrotask();
    expect(store2.getSnapshot().context.user).toBeUndefined();

    unsubscribe();
  });

  it('does not rehydrate from unrelated storage names', async () => {
    const baseStorage = createMemoryStorage();
    const storage = createBroadcastStorage(baseStorage);
    const store = createCounterStore(storage);
    const unsubscribe = subscribeToBroadcastStorage(store);
    const sender = new MockBroadcastChannel('xstate-store');

    baseStorage.setItem(
      'other',
      JSON.stringify({ context: { count: 100 }, version: 0 })
    );
    sender.postMessage({ type: 'xstate-store-update', name: 'other' });
    await waitForMicrotask();

    expect(store.getSnapshot().context.count).toBe(0);

    unsubscribe();
    sender.close();
  });

  it('reports a failed rehydrate read through onError', async () => {
    const error = new Error('read failed');
    const onError = vi.fn();
    const baseStorage: StateStorage = {
      ...createMemoryStorage(),
      getItem: () => Promise.reject(error)
    };
    const store = createStore({
      context: { count: 0 },
      on: { inc: (context) => ({ count: context.count + 1 }) }
    }).with(
      persist({
        name: 'counter',
        storage: createBroadcastStorage(baseStorage),
        skipHydration: true,
        onError
      })
    );
    const unsubscribe = subscribeToBroadcastStorage(store);
    const sender = new MockBroadcastChannel('xstate-store');

    sender.postMessage({ type: 'xstate-store-update', name: 'counter' });
    await waitForMicrotask();

    expect(onError).toHaveBeenCalledExactlyOnceWith(error);

    unsubscribe();
    sender.close();
  });

  it('throws when subscribing a store without broadcast storage', () => {
    const store = createCounterStore(createMemoryStorage());

    expect(() => subscribeToBroadcastStorage(store)).toThrow(
      'subscribeToBroadcastStorage: store storage must be wrapped with createBroadcastStorage()'
    );
  });

  describe('with a throttled write pending', () => {
    type Todos = { items: string[] };

    function createTodoStore(
      baseStorage: StateStorage,
      options?: Partial<Parameters<typeof persist<Todos, any, any>>[0]>
    ) {
      const store = createStore({
        context: { items: [] } as Todos,
        on: {
          add: (context, event: { item: string }) => ({
            items: [...context.items, event.item]
          })
        }
      }).with(
        persist({
          name: 'todos',
          storage: createBroadcastStorage(baseStorage),
          throttle: 1000,
          ...options
        } as any)
      );
      subscribeToBroadcastStorage(store);
      return store;
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['snapshot', 'event'] as const)(
      'does not overwrite a newer write from another tab (%s strategy)',
      async (strategy) => {
        const baseStorage = createMemoryStorage();
        const store1 = createTodoStore(baseStorage, { strategy });
        const store2 = createTodoStore(baseStorage, { strategy });

        store1.trigger.add({ item: 'old' });
        store2.trigger.add({ item: 'new' });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        expect(store1.getSnapshot().context.items).toEqual(['new']);
        expect(store2.getSnapshot().context.items).toEqual(['new']);
        const reloaded = createTodoStore(baseStorage, { strategy });
        expect(reloaded.getSnapshot().context.items).toEqual(['new']);
      }
    );

    it.each(['snapshot', 'event'] as const)(
      'does not write the old change when a subscriber flushes during a rehydration (%s strategy)',
      async (strategy) => {
        const baseStorage = createMemoryStorage();
        const store1 = createTodoStore(baseStorage, { strategy });
        const store2 = createTodoStore(baseStorage, { strategy });

        store1.trigger.add({ item: 'old' });
        store1.subscribe(() => void flushStorage(store1));
        store2.trigger.add({ item: 'new' });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        expect(store1.getSnapshot().context.items).toEqual(['new']);
        expect(store2.getSnapshot().context.items).toEqual(['new']);
        const reloaded = createTodoStore(baseStorage, { strategy });
        expect(reloaded.getSnapshot().context.items).toEqual(['new']);
      }
    );

    it('writes the result of a custom merge when a subscriber flushes during a rehydration', async () => {
      const baseStorage = createMemoryStorage();
      const merge = (persisted: Partial<Todos>, current: Todos) => ({
        items: [...new Set([...(persisted.items ?? []), ...current.items])]
      });
      const store1 = createTodoStore(baseStorage, { merge });
      const store2 = createTodoStore(baseStorage, { merge });

      store1.trigger.add({ item: 'a' });
      store1.subscribe(() => void flushStorage(store1));
      store2.trigger.add({ item: 'b' });
      await flushStorage(store2);
      await vi.advanceTimersByTimeAsync(0);

      const reloaded = createTodoStore(baseStorage, { merge });
      expect(reloaded.getSnapshot().context.items).toEqual(['b', 'a']);
    });

    it('writes a change that brings back the context from before a rehydration', async () => {
      const baseStorage = createMemoryStorage();
      const createItemsStore = () => {
        const store = createStore({
          context: { items: [] } as Todos,
          on: { set: (_, event: { context: Todos }) => event.context }
        }).with(
          persist({
            name: 'todos',
            storage: createBroadcastStorage(baseStorage),
            throttle: 1000
          })
        );
        subscribeToBroadcastStorage(store);
        return store;
      };
      const store1 = createItemsStore();
      const store2 = createItemsStore();
      const context = { items: ['old'] };

      store1.trigger.set({ context });
      store2.trigger.set({ context: { items: ['new'] } });
      await flushStorage(store2);
      await vi.advanceTimersByTimeAsync(0);
      store1.trigger.set({ context });
      await flushStorage(store1);

      const reloaded = createItemsStore();
      expect(reloaded.getSnapshot().context.items).toEqual(['old']);
    });

    it.each([true, false])(
      'writes a change that a subscriber makes during a rehydration with the old context (flush: %s)',
      async (flush) => {
        const baseStorage = createMemoryStorage();
        const createItemsStore = () => {
          const store = createStore({
            context: { items: [] } as Todos,
            on: { set: (_, event: { context: Todos }) => event.context }
          }).with(
            persist({
              name: 'todos',
              storage: createBroadcastStorage(baseStorage),
              throttle: 1000
            })
          );
          subscribeToBroadcastStorage(store);
          return store;
        };
        const store1 = createItemsStore();
        const store2 = createItemsStore();
        const context = { items: ['old'] };

        store1.trigger.set({ context });
        let restored = false;
        store1.subscribe((snapshot) => {
          if (restored || snapshot.context.items[0] !== 'new') return;
          restored = true;
          store1.trigger.set({ context });
          if (flush) void flushStorage(store1);
        });
        store2.trigger.set({ context: { items: ['new'] } });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        expect(restored).toBe(true);
        expect(store1.getSnapshot().context.items).toEqual(['old']);
        const reloaded = createItemsStore();
        expect(reloaded.getSnapshot().context.items).toEqual(['old']);
      }
    );

    it('does not write received data back over an edit in another tab', async () => {
      const baseStorage = createMemoryStorage();
      const store1 = createTodoStore(baseStorage);
      const store2 = createTodoStore(baseStorage);

      store1.trigger.add({ item: 'old' });
      await vi.advanceTimersByTimeAsync(500);
      store2.trigger.add({ item: 'new' });
      await flushStorage(store2);
      await vi.advanceTimersByTimeAsync(100);
      store2.trigger.add({ item: 'newer' });
      await vi.advanceTimersByTimeAsync(1000);

      expect(store1.getSnapshot().context.items).toEqual(['new', 'newer']);
      expect(store2.getSnapshot().context.items).toEqual(['new', 'newer']);
    });

    it('writes an unsaved change to a key that the stored data does not have', async () => {
      const baseStorage = createMemoryStorage();
      const createNoteStore = () => {
        const store = createStore({
          context: { count: 0 } as { count: number; note?: string },
          on: {
            inc: (context) => ({ ...context, count: context.count + 1 }),
            write: (context, event: { note: string }) => ({
              ...context,
              note: event.note
            })
          }
        }).with(
          persist({
            name: 'notes',
            storage: createBroadcastStorage(baseStorage),
            throttle: 1000
          })
        );
        subscribeToBroadcastStorage(store);
        return store;
      };
      const store1 = createNoteStore();
      const store2 = createNoteStore();

      store1.trigger.write({ note: 'draft' });
      store2.trigger.inc();
      await flushStorage(store2);
      await vi.advanceTimersByTimeAsync(1000);

      expect(createNoteStore().getSnapshot().context).toEqual({
        count: 1,
        note: 'draft'
      });
    });

    it.each([
      ['snapshot', 0],
      ['snapshot', 1000],
      ['event', 0],
      ['event', 1000]
    ] as const)(
      'keeps an edit made while stored data is being read (%s strategy, throttle %i)',
      async (strategy, throttle) => {
        const memoryStorage = createMemoryStorage();
        const baseStorage: StateStorage = {
          ...memoryStorage,
          getItem: async (name) => {
            const value = await memoryStorage.getItem(name);
            await new Promise((resolve) => setTimeout(resolve, 100));
            return value;
          }
        };
        const options = { strategy, throttle };
        const store1 = createTodoStore(baseStorage, options);
        const store2 = createTodoStore(baseStorage, options);
        const hydrated = [rehydrateStore(store1), rehydrateStore(store2)];
        await vi.advanceTimersByTimeAsync(100);
        await Promise.all(hydrated);

        store2.trigger.add({ item: 'saved' });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(50);
        store1.trigger.add({ item: 'edit' });
        await vi.advanceTimersByTimeAsync(2000);

        expect(store1.getSnapshot().context.items).toEqual(['edit']);
        expect(store2.getSnapshot().context.items).toEqual(['edit']);
        expect(await memoryStorage.getItem('todos')).toContain('edit');
      }
    );

    it('writes the result of a custom merge', async () => {
      const baseStorage = createMemoryStorage();
      const merge = (persisted: Partial<Todos>, current: Todos) => ({
        items: [...new Set([...(persisted.items ?? []), ...current.items])]
      });
      const store1 = createTodoStore(baseStorage, { merge });
      const store2 = createTodoStore(baseStorage, { merge });

      store1.trigger.add({ item: 'a' });
      store2.trigger.add({ item: 'b' });
      await flushStorage(store2);
      await vi.advanceTimersByTimeAsync(1000);

      const reloaded = createTodoStore(baseStorage, { merge });
      expect(reloaded.getSnapshot().context.items).toEqual(['b', 'a']);
      expect(store2.getSnapshot().context.items).toEqual(['b', 'a']);
    });

    it.each(['snapshot', 'event'] as const)(
      'does not change the pending write when a rehydration is only evaluated (%s strategy)',
      async (strategy) => {
        const baseStorage = createMemoryStorage();
        const store1 = createTodoStore(baseStorage, { strategy });
        store1.trigger.add({ item: 'edit' });

        const [evaluated] = store1.transition(store1.getSnapshot(), {
          type: '__persist.rehydrate',
          state: JSON.stringify(
            strategy === 'event'
              ? { events: [{ type: 'add', item: 'stored' }], version: 0 }
              : { context: { items: ['stored'] }, version: 0 }
          )
        } as any);
        expect(evaluated.context.items).toEqual(['stored']);
        expect(baseStorage.getItem('todos')).toBeNull();

        await vi.advanceTimersByTimeAsync(1000);
        const reloaded = createTodoStore(baseStorage, { strategy });
        expect(reloaded.getSnapshot().context.items).toEqual(['edit']);
      }
    );

    describe('when another event changes nothing that is saved', () => {
      const createPingStore = (
        baseStorage: StateStorage,
        options: { throttle: number; [option: string]: unknown }
      ) => {
        const store = createStore({
          context: { count: 0, hovered: 0 },
          on: {
            set: (context, event: { count: number }) => ({
              ...context,
              count: event.count
            }),
            hover: (context) => ({ ...context, hovered: context.hovered + 1 })
          }
        }).with(
          persist({
            name: 'ping',
            storage: createBroadcastStorage(baseStorage),
            pick: ({ count }: { count: number }) => ({ count }),
            ...options
          } as any)
        );
        subscribeToBroadcastStorage(store);
        return store;
      };

      it.each([undefined, 0])(
        'keeps a pending change when another tab saves the same data again (saved before: %s)',
        async (saved) => {
          const baseStorage = createMemoryStorage();
          if (saved !== undefined) {
            baseStorage.setItem(
              'ping',
              JSON.stringify({ context: { count: saved }, version: 0 })
            );
          }
          const store1 = createPingStore(baseStorage, { throttle: 1000 });
          const store2 = createPingStore(baseStorage, { throttle: 1000 });
          store2.trigger.hover();
          await vi.advanceTimersByTimeAsync(500);
          store1.trigger.set({ count: 7 });
          await vi.advanceTimersByTimeAsync(3000);

          expect(store1.getSnapshot().context.count).toBe(7);
          expect(store2.getSnapshot().context.count).toBe(7);
          expect(baseStorage.getItem('ping')).toContain('"count":7');
        }
      );

      it('takes a change back to the data from before a pending change', async () => {
        const baseStorage = createMemoryStorage();
        const store1 = createPingStore(baseStorage, { throttle: 1000 });
        const store2 = createPingStore(baseStorage, { throttle: 1000 });
        store1.subscribe(({ context }) => {
          if (context.count === 1 && context.hovered < 2)
            store1.trigger.hover();
        });

        store1.trigger.hover();
        store2.trigger.set({ count: 1 });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(100);
        store2.trigger.set({ count: 0 });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(3000);

        expect(store1.getSnapshot().context.count).toBe(0);
        expect(store2.getSnapshot().context.count).toBe(0);
      });

      it('keeps a pending change after a filtered event', async () => {
        const baseStorage = createMemoryStorage();
        const options = {
          throttle: 1000,
          pick: undefined,
          filter: (event: { type: string }) => event.type !== 'hover'
        };
        const store1 = createPingStore(baseStorage, options);
        const store2 = createPingStore(baseStorage, options);

        store1.trigger.hover();
        store1.trigger.set({ count: 7 });
        store2.trigger.set({ count: 0 });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(3000);

        expect(store1.getSnapshot().context.count).toBe(7);
        expect(store2.getSnapshot().context.count).toBe(7);
      });

      it.each([
        ['has another version', { version: 1, migrate: (data: any) => data }],
        [
          'has class instances',
          {
            deserialize: (str: string) => {
              const value = JSON.parse(str);
              value.context.url = new URL('https://example.com');
              return value;
            }
          }
        ]
      ])(
        'keeps a pending change when the same data that is saved again %s',
        async (_, options) => {
          const baseStorage = createMemoryStorage();
          baseStorage.setItem(
            'ping',
            JSON.stringify({ context: { count: 0 }, version: 0 })
          );
          const store1 = createPingStore(baseStorage, {
            throttle: 1000,
            ...options
          });
          const store2 = createPingStore(baseStorage, { throttle: 1000 });

          store1.trigger.hover();
          await flushStorage(store1);
          await vi.advanceTimersByTimeAsync(0);
          store1.trigger.set({ count: 7 });
          store2.trigger.hover();
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(3000);

          expect(baseStorage.getItem('ping')).toContain('"count":7');
        }
      );

      it('takes data that was replaced by its own write during a slow read', async () => {
        const memoryStorage = createMemoryStorage();
        const baseStorage: StateStorage = {
          ...memoryStorage,
          getItem: async (name) => {
            const value = await memoryStorage.getItem(name);
            await new Promise((resolve) => setTimeout(resolve, 20));
            return value;
          }
        };
        const store1 = createPingStore(baseStorage, { throttle: 1000 });
        const store2 = createPingStore(baseStorage, { throttle: 1000 });
        const hydrated = [rehydrateStore(store1), rehydrateStore(store2)];
        await vi.advanceTimersByTimeAsync(20);
        await Promise.all(hydrated);
        const save = async (count: number) => {
          store2.trigger.set({ count });
          await flushStorage(store2);
        };

        store1.trigger.set({ count: 6 });
        await vi.advanceTimersByTimeAsync(990);
        await save(5);
        await vi.advanceTimersByTimeAsync(5);
        store1.trigger.set({ count: 7 });
        await vi.advanceTimersByTimeAsync(100);
        store1.trigger.set({ count: 8 });
        await vi.advanceTimersByTimeAsync(100);
        await save(5);
        await vi.advanceTimersByTimeAsync(3000);

        expect(store1.getSnapshot().context.count).toBe(5);
        expect(await memoryStorage.getItem('ping')).toContain('"count":5');
      });

      it('takes data that is equal to the context before a pending change but was not stored', async () => {
        const baseStorage = createMemoryStorage();
        const store1 = createPingStore(baseStorage, { throttle: 1000 });
        const store2 = createPingStore(baseStorage, { throttle: 1000 });

        store1.trigger.set({ count: 5 });
        await clearStorage(store1);
        store1.trigger.set({ count: 7 });
        store2.trigger.set({ count: 5 });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(3000);

        expect(store1.getSnapshot().context.count).toBe(5);
        expect(store2.getSnapshot().context.count).toBe(5);
      });

      it('takes unchanged data when no change is pending', async () => {
        const baseStorage = createMemoryStorage();
        const store1 = createPingStore(baseStorage, { throttle: 1000 });
        const store2 = createPingStore(baseStorage, { throttle: 1000 });

        store1.trigger.set({ count: 7 });
        await clearStorage(store1);
        store2.trigger.hover();
        await vi.advanceTimersByTimeAsync(3000);

        expect(store1.getSnapshot().context.count).toBe(0);
      });

      it.each([0, 1000])(
        'takes the data that was read when nothing to save changed during the read (throttle %i)',
        async (throttle) => {
          const memoryStorage = createMemoryStorage();
          const baseStorage: StateStorage = {
            ...memoryStorage,
            getItem: async (name) => {
              const value = await memoryStorage.getItem(name);
              await new Promise((resolve) => setTimeout(resolve, 50));
              return value;
            }
          };
          const store1 = createPingStore(baseStorage, { throttle });
          const store2 = createPingStore(baseStorage, { throttle });
          const hydrated = [rehydrateStore(store1), rehydrateStore(store2)];
          await vi.advanceTimersByTimeAsync(50);
          await Promise.all(hydrated);

          store2.trigger.set({ count: 5 });
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(20);
          store1.trigger.hover();
          await vi.advanceTimersByTimeAsync(100);
          store1.trigger.hover();
          await vi.advanceTimersByTimeAsync(3000);

          expect(store1.getSnapshot().context.count).toBe(5);
          expect(await memoryStorage.getItem('ping')).toContain('"count":5');
        }
      );
    });

    describe('compares the restored context with the stored data', () => {
      type Profile = { count: number; user: { name: string }; note?: string };

      function createProfileStore(
        baseStorage: StateStorage,
        options?: Partial<Parameters<typeof persist<Profile, any, any>>[0]>
      ) {
        const store = createStore({
          context: { count: 0, user: { name: '' } } as Profile,
          on: {
            set: (_, event: { context: Profile }) => event.context
          }
        }).with(
          persist({
            name: 'profile',
            storage: createBroadcastStorage(baseStorage),
            throttle: 1000,
            ...options
          } as any)
        );
        subscribeToBroadcastStorage(store);
        return store;
      }

      it('writes the removal of a key that a custom merge keeps', async () => {
        const baseStorage = createMemoryStorage();
        const merge = (persisted: Partial<Profile>, current: Profile) => {
          const { note: _, ...context } = { ...current, ...persisted };
          return 'note' in current
            ? { ...context, note: current.note }
            : context;
        };
        const user = { name: 'a' };
        const store1 = createProfileStore(baseStorage, { merge });
        store1.trigger.set({ context: { count: 0, user, note: 'draft' } });
        await flushStorage(store1);
        const store2 = createProfileStore(baseStorage);

        store1.trigger.set({ context: { count: 0, user } });
        store2.trigger.set({ context: { count: 1, user, note: 'draft' } });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        const reloaded = createProfileStore(baseStorage);
        expect(reloaded.getSnapshot().context).toEqual({ count: 1, user });
      });

      it('writes the result of a custom merge that changes its input', async () => {
        const baseStorage = createMemoryStorage();
        const merge = (persisted: Partial<Profile>, current: Profile) =>
          Object.assign(persisted, { note: current.note }) as Profile;
        const store1 = createProfileStore(baseStorage, { merge });
        const store2 = createProfileStore(baseStorage);
        const user = { name: 'a' };

        store1.trigger.set({ context: { count: 0, user, note: 'draft' } });
        store2.trigger.set({ context: { count: 1, user } });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        const reloaded = createProfileStore(baseStorage);
        expect(reloaded.getSnapshot().context).toEqual({
          count: 1,
          user,
          note: 'draft'
        });
      });

      it.each([
        [
          'pick',
          { pick: ({ user }: Profile) => ({ user: { name: user.name } }) }
        ],
        [
          'merge',
          {
            merge: (persisted: Partial<Profile>, current: Profile) => ({
              ...current,
              ...persisted,
              user: { ...current.user, ...persisted.user }
            })
          }
        ]
      ])(
        'does not write received data back when `%s` copies nested objects',
        async (_, options) => {
          const baseStorage = createMemoryStorage();
          const store1 = createProfileStore(baseStorage, options);
          const store2 = createProfileStore(baseStorage, options);
          const setName = (store: typeof store1, name: string) =>
            store.trigger.set({ context: { count: 0, user: { name } } });

          setName(store1, 'old');
          await vi.advanceTimersByTimeAsync(500);
          setName(store2, 'new');
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(100);
          setName(store2, 'newer');
          await vi.advanceTimersByTimeAsync(1000);

          expect(store1.getSnapshot().context.user.name).toBe('newer');
          expect(store2.getSnapshot().context.user.name).toBe('newer');
        }
      );

      it('does not write received data back when only the order of keys differs', async () => {
        const baseStorage = createMemoryStorage();
        const store1 = createProfileStore(baseStorage);
        const store2 = createProfileStore(baseStorage);

        store1.trigger.set({
          context: { note: 'old', user: { name: '' }, count: 0 }
        });
        await vi.advanceTimersByTimeAsync(500);
        store2.trigger.set({
          context: { count: 0, user: { name: '' }, note: 'new' }
        });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(100);
        store2.trigger.set({
          context: { count: 0, user: { name: '' }, note: 'newer' }
        });
        await vi.advanceTimersByTimeAsync(1000);

        expect(store1.getSnapshot().context.note).toBe('newer');
        expect(store2.getSnapshot().context.note).toBe('newer');
      });

      it('does not write received data back when a custom merge changes the order of nested keys', async () => {
        type Settings = { user: { name: string; age: number } };
        const baseStorage = createMemoryStorage();
        const createSettingsStore = (
          merge?: (persisted: Partial<Settings>, current: Settings) => Settings
        ) => {
          const store = createStore({
            context: { user: { name: '', age: 0 } } as Settings,
            on: { set: (_, event: { context: Settings }) => event.context }
          }).with(
            persist({
              name: 'settings',
              storage: createBroadcastStorage(baseStorage),
              throttle: 1000,
              merge
            })
          );
          subscribeToBroadcastStorage(store);
          return store;
        };
        const store1 = createSettingsStore((persisted, current) => ({
          user: { ...current.user, ...persisted.user }
        }));
        const store2 = createSettingsStore();

        store1.trigger.set({ context: { user: { name: 'old', age: 1 } } });
        await vi.advanceTimersByTimeAsync(500);
        store2.trigger.set({ context: { user: { age: 1, name: 'new' } } });
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(100);
        store2.trigger.set({ context: { user: { age: 1, name: 'newer' } } });
        await vi.advanceTimersByTimeAsync(1000);

        expect(store1.getSnapshot().context.user.name).toBe('newer');
        expect(store2.getSnapshot().context.user.name).toBe('newer');
      });

      it.each([
        [
          'adds changing metadata',
          {
            serialize: (value: any) =>
              JSON.stringify({ ...value, id: Math.random() })
          },
          'x'
        ],
        [
          'keeps dates and maps',
          {
            serialize: (value: any) =>
              JSON.stringify({
                ...value,
                context: {
                  ...value.context,
                  extra: {
                    date: value.context.extra.date.getTime(),
                    map: [...value.context.extra.map]
                  }
                }
              }),
            deserialize: (str: string) => {
              const value = JSON.parse(str);
              const { date, map } = value.context.extra;
              value.context.extra = { date: new Date(date), map: new Map(map) };
              return value;
            }
          },
          { date: new Date(5), map: new Map([['a', { b: 1 }]]) }
        ],
        ['leaves out functions', {}, () => {}]
      ])(
        'does not write received data back when the serializer %s',
        async (_, options, extra) => {
          const baseStorage = createMemoryStorage();
          const createExtraStore = () => {
            const store = createStore({
              context: { name: '', extra: extra as unknown },
              on: {
                rename: (context, event: { name: string }) => ({
                  ...context,
                  name: event.name
                })
              }
            }).with(
              persist({
                name: 'extra',
                storage: createBroadcastStorage(baseStorage),
                throttle: 1000,
                ...options
              })
            );
            subscribeToBroadcastStorage(store);
            return store;
          };
          const store1 = createExtraStore();
          const store2 = createExtraStore();

          store1.trigger.rename({ name: 'old' });
          await vi.advanceTimersByTimeAsync(500);
          store2.trigger.rename({ name: 'new' });
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(100);
          store2.trigger.rename({ name: 'newer' });
          await vi.advanceTimersByTimeAsync(1000);

          expect(store1.getSnapshot().context.name).toBe('newer');
          expect(store2.getSnapshot().context.name).toBe('newer');
        }
      );

      it.each([
        [
          'a custom merge',
          {
            merge: (persisted: any, current: any) => ({
              ...current,
              ...persisted,
              date: new Date(persisted.date)
            })
          }
        ],
        [
          'a custom deserializer',
          {
            deserialize: (str: string) => {
              const value = JSON.parse(str);
              value.context.date = new Date(value.context.date);
              return value;
            }
          }
        ],
        [
          'a migration',
          {
            version: 1,
            migrate: (persisted: any) => ({
              ...persisted,
              date: new Date(persisted.date)
            })
          }
        ]
      ])(
        'does not write received data back when %s restores a date',
        async (_, options) => {
          const baseStorage = createMemoryStorage();
          const createDateStore = (options?: {}) => {
            const store = createStore({
              context: { name: '', date: new Date(5) },
              on: {
                rename: (context, event: { name: string }) => ({
                  ...context,
                  name: event.name
                })
              }
            }).with(
              persist({
                name: 'date',
                storage: createBroadcastStorage(baseStorage),
                throttle: 1000,
                ...options
              })
            );
            subscribeToBroadcastStorage(store);
            return store;
          };
          const store1 = createDateStore(options);
          const store2 = createDateStore();

          store1.trigger.rename({ name: 'old' });
          await vi.advanceTimersByTimeAsync(500);
          store2.trigger.rename({ name: 'new' });
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(100);
          store2.trigger.rename({ name: 'newer' });
          await vi.advanceTimersByTimeAsync(1000);

          expect(store1.getSnapshot().context.name).toBe('newer');
          expect(store2.getSnapshot().context.name).toBe('newer');
        }
      );

      it('restores migrated data that cannot be serialized without `pick`', async () => {
        const baseStorage = createMemoryStorage();
        const onError = vi.fn();
        const store = createStore({
          context: { count: 0, total: 0n },
          on: { inc: (context) => ({ ...context, count: context.count + 1 }) }
        }).with(
          persist({
            name: 'counts',
            storage: baseStorage,
            throttle: 1000,
            version: 1,
            pick: ({ count }) => ({ count }),
            migrate: ({ count }) => ({ count, total: BigInt(count) }),
            onError
          })
        );

        store.trigger.inc();
        baseStorage.setItem(
          'counts',
          JSON.stringify({ context: { count: 50 }, version: 0 })
        );
        await rehydrateStore(store);
        await vi.advanceTimersByTimeAsync(1000);

        expect(onError).not.toHaveBeenCalled();
        expect(store.getSnapshot().context).toEqual({ count: 50, total: 50n });
        expect(
          JSON.parse(baseStorage.getItem('counts') as string).context
        ).toEqual({ count: 50 });
      });

      it.each([
        [
          'a key',
          ({ count }: any) => ({ count, user: { name: '' }, total: count }),
          ({ count, user }: any) => ({ count, user })
        ],
        [
          'a nested key',
          ({ count }: any) => ({ count, user: { name: '', total: count } }),
          ({ count, user }: any) => ({ count, user: { name: user.name } })
        ]
      ])(
        'does not write received data back when a migration adds %s that `pick` leaves out',
        async (_, migrate, pick) => {
          const baseStorage = createMemoryStorage();
          const store1 = createProfileStore(baseStorage, {
            version: 1,
            migrate,
            pick
          });
          const store2 = createProfileStore(baseStorage);
          const setCount = (store: typeof store1, count: number) =>
            store.trigger.set({ context: { count, user: { name: '' } } });

          setCount(store1, 1);
          await vi.advanceTimersByTimeAsync(500);
          setCount(store2, 2);
          await flushStorage(store2);
          await vi.advanceTimersByTimeAsync(100);
          setCount(store2, 3);
          await vi.advanceTimersByTimeAsync(1000);

          expect(store1.getSnapshot().context.count).toBe(3);
          expect(store2.getSnapshot().context.count).toBe(3);
        }
      );

      it('writes the removal of a key that a custom merge keeps out of migrated data', async () => {
        const baseStorage = createMemoryStorage();
        const user = { name: '' };
        const store = createProfileStore(baseStorage, {
          version: 1,
          migrate: (persisted: any) => persisted,
          pick: (context) => context,
          merge: ({ note: _, ...persisted }, current) => ({
            ...current,
            ...persisted
          })
        });

        store.trigger.set({ context: { count: 0, user } });
        baseStorage.setItem(
          'profile',
          JSON.stringify({ context: { count: 1, user, note: 'a' }, version: 0 })
        );
        await rehydrateStore(store);
        await vi.advanceTimersByTimeAsync(1000);

        expect(
          JSON.parse(baseStorage.getItem('profile') as string).context
        ).toEqual({ count: 1, user });
      });

      it('writes a change that makes `pick` leave out a stored key', async () => {
        const baseStorage = createMemoryStorage();
        const createSessionStore = () => {
          const store = createStore({
            context: { token: 'a', count: 0, remember: true },
            on: {
              forget: (context) => ({ ...context, remember: false }),
              inc: (context) => ({ ...context, count: context.count + 1 })
            }
          }).with(
            persist({
              name: 'session',
              storage: createBroadcastStorage(baseStorage),
              throttle: 1000,
              pick: ({ token, count, remember }) =>
                remember ? { token, count } : { count }
            })
          );
          subscribeToBroadcastStorage(store);
          return store;
        };
        const store1 = createSessionStore();
        const store2 = createSessionStore();

        store1.trigger.forget();
        store2.trigger.inc();
        await flushStorage(store2);
        await vi.advanceTimersByTimeAsync(1000);

        expect(
          JSON.parse(baseStorage.getItem('session') as string).context
        ).toEqual({ count: 1 });
      });
    });
  });
});

it('ignores a read that completes after a newer hydration and edit', async () => {
  const storage = createMemoryStorage();
  const store = createCounterStore(storage);
  let resolve!: (data: string) => void;
  const slow = new Promise<string>((done) => {
    resolve = done;
  });
  storage.getItem = () => slow;
  const older = rehydrateStore(store);
  storage.getItem = () => JSON.stringify({ context: { count: 4 }, version: 0 });
  await rehydrateStore(store);
  store.trigger.inc();
  resolve(JSON.stringify({ context: { count: 1 }, version: 0 }));
  await older;
  expect(store.getSnapshot().context.count).toBe(5);
});
