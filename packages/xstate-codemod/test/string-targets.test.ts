import { describe, expect, it } from 'vitest';
import { stringTargets } from '../src/transforms/string-targets.ts';
import { applyTransform, normalize } from './helpers.ts';

describe('string-targets', () => {
  it('wraps on/onDone/onError/always/after string transitions', () => {
    const input = `import { createMachine } from 'xstate';
createMachine({
  initial: 'a',
  states: {
    a: {
      on: { EVT: 'b' },
      onDone: 'done',
      onError: 'err',
      always: 'c',
      after: { 1000: 'b' }
    },
    b: {},
    c: {},
    done: {},
    err: {}
  }
});`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(true);
    expect(output).toContain("on: { EVT: { target: 'b' } }");
    expect(output).toContain("onDone: { target: 'done' }");
    expect(output).toContain("onError: { target: 'err' }");
    expect(output).toContain("always: { target: 'c' }");
    expect(output).toContain("after: { 1000: { target: 'b' } }");
  });

  it('does not touch initial or existing target', () => {
    const input = `import { createMachine } from 'xstate';
createMachine({
  initial: 'a',
  states: {
    a: { on: { EVT: { target: 'b', actions: [] } } },
    b: {}
  }
});`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(false);
    expect(output).toContain("initial: 'a'");
    expect(output).toContain("target: 'b'");
  });

  it('handles arrays of string transitions', () => {
    const input = `import { createMachine } from 'xstate';
createMachine({
  states: {
    a: { on: { EVT: ['b', 'c'] } }
  }
});`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(true);
    expect(output).toContain("[{ target: 'b' }, { target: 'c' }]");
  });

  it('works with setup(...).createMachine(...) form', () => {
    const input = `import { setup } from 'xstate';
setup({}).createMachine({
  states: { a: { on: { EVT: 'b' } }, b: {} }
});`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(true);
    expect(output).toContain("on: { EVT: { target: 'b' } }");
  });

  it("does not touch a plain object not passed to createMachine (mustn't-touch case)", () => {
    const input = `const config = {
  states: { a: { on: { EVT: 'b' } } }
};
someOtherFn({ on: { EVT: 'b' } });`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(false);
    expect(normalize(output)).toBe(normalize(input));
  });

  it.each([
    "{ src: 'loader', onSnapshot: ('progress') }",
    "{ src: 'loader', onSnapshot: [('progress')] }",
    "{ src: 'loader', onSnapshot: (['progress']) }",
    "({ src: 'loader', onSnapshot: 'progress' })",
    "[(({ src: 'loader', onSnapshot: 'progress' }))]",
    "([{ src: 'loader', onSnapshot: 'progress' }])"
  ])(
    'wraps onSnapshot inside invoke: %s without removing parentheses',
    (invoke) => {
      const input = `import { createMachine } from 'xstate';
createMachine({ invoke: ${invoke}, states: { progress: {} } });`;
      const { output } = applyTransform(stringTargets, input);
      expect(output).toContain(
        invoke.replace("'progress'", "{ target: 'progress' }")
      );
      expect(applyTransform(stringTargets, output).changed).toBe(false);
    }
  );

  it('wraps onDone/onError/onSnapshot string transitions inside invoke (object and array form)', () => {
    const input = `import { createMachine } from 'xstate';
createMachine({
  initial: 'a',
  states: {
    a: {
      invoke: { src: 'loader', onDone: 'b', onError: 'c', onSnapshot: 'b' }
    },
    b: {
      invoke: [
        { src: 'one', onDone: 'c' },
        { src: 'two', onError: 'a', onSnapshot: 'a' }
      ]
    },
    c: {}
  }
});`;
    const { output, changed } = applyTransform(stringTargets, input);
    expect(changed).toBe(true);
    expect(output).toContain("onDone: { target: 'b' }");
    expect(output).toContain("onError: { target: 'c' }");
    expect(output).toContain("onDone: { target: 'c' }");
    expect(output).toContain("onError: { target: 'a' }");
    expect(output).toContain("onSnapshot: { target: 'b' }");
    expect(output).toContain("onSnapshot: { target: 'a' }");
  });
});

it.each(['createFSM', 'setup({}).createFSM', 'fsm.createFSM', 'makeFSM'])(
  'migrates FSM targets in %s while retaining initial',
  (call) => {
    const input = `import { createFSM as makeFSM } from 'xstate/fsm';
${call}({ initial: 'a', states: {
 a: { on: { GO: 'b' }, always: \`b\` }, b: {}
}});`;
    const first = applyTransform(stringTargets, input);
    expect(first.changed).toBe(true);
    expect(first.output).toContain("initial: 'a'");
    expect(first.output).toContain("GO: { target: 'b' }");
    expect(first.output).toContain('always: { target: `b` }');
    expect(applyTransform(stringTargets, first.output).changed).toBe(false);
  }
);
