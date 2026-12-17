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
