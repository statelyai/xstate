import { expect, it } from 'vitest';
import { createStore } from '../src/index.ts';

it('does not keep an inspector that throws on its initial notification', () => {
  const store = createStore({
    context: { count: 0 },
    on: { inc: (context) => ({ count: context.count + 1 }) }
  });
  const calls: unknown[] = [];
  const throwingInspector = () => {
    calls.push('called');
    throw new Error('inspector failed');
  };

  // The caller never receives a subscription handle when this throws, so the
  // observer must not stay registered.
  expect(() => store.inspect(throwingInspector)).toThrow('inspector failed');

  expect(() => store.trigger.inc()).not.toThrow();
  expect(calls).toEqual(['called']);
});

it('keeps the first subscription when registering the same observer throws', () => {
  const store = createStore({
    context: { count: 0 },
    on: { inc: (context) => ({ count: context.count + 1 }) }
  });
  let calls = 0;
  const observer = {
    next() {
      if (++calls === 2) {
        throw new Error('second registration failed');
      }
    }
  };

  const subscription = store.inspect(observer);
  expect(() => store.inspect(observer)).toThrow('second registration failed');

  store.trigger.inc();
  expect(calls).toBe(3);

  subscription.unsubscribe();
  store.trigger.inc();
  expect(calls).toBe(3);
});

it('keeps a nested subscription when the outer registration throws', () => {
  const store = createStore({
    context: { count: 0 },
    on: { inc: (context) => ({ count: context.count + 1 }) }
  });
  let calls = 0;
  let nested: { unsubscribe(): void } | undefined;
  const observer = {
    next() {
      if (++calls === 1) {
        nested = store.inspect(observer);
        throw new Error('outer registration failed');
      }
    }
  };

  expect(() => store.inspect(observer)).toThrow('outer registration failed');
  store.trigger.inc();
  expect(calls).toBe(3);

  nested?.unsubscribe();
  store.trigger.inc();
  expect(calls).toBe(3);
});
