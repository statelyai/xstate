import { describe, expect, it } from 'vitest';
import { reportRemovedApis } from '../src/transforms/report-removed-apis.ts';
import { applyTransform } from './helpers.ts';

describe('report-removed-apis', () => {
  it('reports removed APIs with file:line and never mutates', () => {
    const input = `import { assign, fromPromise, and } from 'xstate';
const a = assign({ count: 0 });
const p = fromPromise(async () => {});
const g = and(['x', 'y']);`;
    const { output, changed, notes, sites } = applyTransform(
      reportRemovedApis,
      input,
      'src/machine.ts'
    );

    expect(changed).toBe(false);
    // File untouched.
    expect(output).toBe(input);

    // Detects each usage (not the import specifier itself).
    const joined = notes.join('\n');
    expect(joined).toContain("'assign'");
    expect(joined).toContain("'fromPromise'");
    expect(joined).toContain("'and'");
    // file:line format present.
    expect(notes.some((n) => /machine\.ts:\d+:\d+/.test(n))).toBe(true);
    // Replacement hints present.
    expect(joined).toContain('createAsyncLogic');
    // Structured sites mirror the notes.
    expect(sites).toHaveLength(notes.length);
    expect(sites[0]).toMatchObject({
      file: expect.stringMatching(/machine\.ts$/),
      line: 2,
      api: 'assign',
      hint: expect.stringContaining('{ context }')
    });
    expect(sites[0].hint).toContain('`enq(actions.x)` ignores return values');
    expect(notes[0]).toContain(`:${sites[0].line}:${sites[0].column} `);
  });

  it('reports removed v5 helpers', () => {
    const input = `import { toObserver, pathToStateValue, SpecialTargets } from 'xstate';
const o = toObserver(() => {});
const v = pathToStateValue(['a', 'b']);
const t = SpecialTargets.Internal;`;
    const { notes } = applyTransform(reportRemovedApis, input, 'src/c.ts');
    const joined = notes.join('\n');
    expect(joined).toContain("'toObserver'");
    expect(joined).toContain("'pathToStateValue'");
    expect(joined).toContain("'SpecialTargets'");
  });

  it('respects aliases', () => {
    const input = `import { assign as set } from 'xstate';
const a = set({ x: 1 });`;
    const { notes } = applyTransform(reportRemovedApis, input, 'src/a.ts');
    // Reports canonical name 'assign' even though used as `set`.
    expect(notes.some((n) => n.includes("'assign'"))).toBe(true);
  });

  it('does not report APIs imported from other libraries', () => {
    const input = `import { assign } from 'lodash';
const a = assign({}, b);`;
    const { changed, notes } = applyTransform(
      reportRemovedApis,
      input,
      'src/b.ts'
    );
    expect(changed).toBe(false);
    expect(notes).toHaveLength(0);
  });

  it('does not report member names that match an import', () => {
    const input = `import { emit } from 'xstate';
const a = emit({ type: 'A' });
const f = (args, enq) => enq.emit({ type: 'B' });
const o = { emit: 1 };`;
    const { sites } = applyTransform(reportRemovedApis, input, 'src/c.ts');
    expect(sites?.map((s) => s.line)).toEqual([2]);
  });

  it.each([
    'getInitialSnapshot',
    'getNextSnapshot',
    'GuardPredicate',
    'GuardArgs',
    'InterpreterFrom',
    'MachineImplementationsFrom',
    'PromiseActorRef',
    'TransitionSnapshot',
    'InspectedSnapshotEvent',
    'AssignAction',
    'StateMachineDefinition',
    'MachineOptions',
    'AnyInterpreter',
    'NoInfer',
    'SingleOrArray'
  ])('reports the removed export %s', (name) => {
    const input = `import { ${name} } from 'xstate';
export const value = ${name};`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites.map((s) => [s.api, s.line])).toEqual([[name, 2]]);
  });

  it('reports systemId in createActor, invoke and spawn options', () => {
    const input = `import { createMachine, createActor as start, assign, spawnChild, setup } from 'xstate';
const a = start(machine, { systemId: 'a' });
const b = createMachine({
  invoke: { src: 'x', systemId: 'b' },
  states: { s: { invoke: [{ src: 'y', systemId }] } },
  context: ({ spawn }) => ({ ref: spawn(logic, { systemId: 'd' }) })
});
const c = setup({}).createMachine({
  entry: spawnChild(logic, { 'systemId': 'e' }),
  on: { GO: { actions: assign(({ spawn }) => ({ ref: spawn(logic, { systemId: 'f' }) })) } }
});
const d = (args, enq) => enq.spawn(logic, { systemId: 'g' });`;
    const { sites, changed } = applyTransform(reportRemovedApis, input);
    expect(changed).toBe(false);
    expect(
      sites.filter((s) => s.api === 'systemId').map((s) => s.line)
    ).toEqual([2, 4, 5, 6, 9, 10, 12]);
  });

  it('reports systemId in createActor options through a namespace import', () => {
    const input = `import * as xstate from 'xstate';
xstate.createActor(machine, { systemId: 'a' });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites.map((s) => s.api)).toEqual(['systemId']);
  });

  it('does not report unrelated systemId properties', () => {
    const input = `import { createActor, createMachine } from 'xstate';
const host = { systemId: 'a' };
register({ systemId: 'b' });
createActor(machine, { input: { systemId: 'c' } });
createMachine({
  context: { systemId: 'd', invoke: { systemId: 'e' } },
  invoke: { src: 'x', input: { systemId: 'f' } }
});
spawn(worker, { systemId: 'g' });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites).toEqual([]);
  });

  it('reports systemId in invoke through aliased and shared factories', () => {
    const input = `import { createMachine as createV5Machine, setup } from 'xstate';
import { shared } from './shared';
import { appSetup } from '@/machines';
createV5Machine({ invoke: { src: 'x', systemId: 'a' } });
setup({}).extend({}).createMachine({ invoke: { src: 'x', systemId: 'b' } });
shared.createMachine({ invoke: { src: 'x', systemId: 'c' } });
appSetup.createMachine({ invoke: { src: 'x', systemId: 'd' } });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(
      sites.filter((s) => s.api === 'systemId').map((s) => s.line)
    ).toEqual([4, 5, 6, 7]);
  });

  it('reports quoted computed systemId keys', () => {
    const input = `import { createActor } from 'xstate';
createActor(machine, { ['systemId']: 'a' });
createActor(machine, { [systemId]: 'b' });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites.map((s) => [s.api, s.line])).toEqual([['systemId', 2]]);
  });

  it('reports systemId in namespace interpret calls', () => {
    const input = `import * as X from 'xstate';
X.interpret(logic, { systemId: 'a' });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(
      sites.filter((s) => s.api === 'systemId').map((s) => s.line)
    ).toEqual([2]);
  });

  it('follows renamed spawn through parentheses in an aliased machine', () => {
    const input = `import { createMachine as machine } from 'xstate';
machine({
  context: (({spawn: start}) => ({ ref: start(worker, {systemId: 'child'}) }))
});`;
    expect(
      applyTransform(reportRemovedApis, input).sites.map((s) => s.api)
    ).toEqual(['systemId']);
  });

  it('reports systemId when the context spawn is renamed', () => {
    const input = `import { createMachine } from 'xstate';
const { spawn: launch } = tools;
createMachine({
  context: ({ spawn: start }) => ({
    child: start(worker, { systemId: 'a' }),
    other: launch(worker, { systemId: 'b' })
  })
});
createMachine({
  context: () => {
    const useTool = ({ spawn: run }) => run(worker, { systemId: 'c' });
    return useTool(tools);
  }
});
createMachine({
  context({ spawn: start }) {
    return { child: start(worker, { systemId: 'd' }) };
  }
});`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites.map((s) => [s.api, s.line])).toEqual([
      ['systemId', 5],
      ['systemId', 17]
    ]);
  });

  it('does not report systemId in machines of another package', () => {
    const input = `import { createActor } from 'xstate';
import { workflow, createMachine } from 'workflow-sdk';
workflow.createMachine({ invoke: { systemId: 'a' } });
createMachine({ invoke: { systemId: 'b' } });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites).toEqual([]);
  });

  it('does not report systemId in files without XState', () => {
    const input = `import { createActor, createMachine } from 'other';
createActor(machine, { systemId: 'a' });
createMachine({ invoke: { systemId: 'b' } });
enq.spawn(logic, { systemId: 'c' });`;
    const { sites } = applyTransform(reportRemovedApis, input);
    expect(sites).toEqual([]);
  });
});
