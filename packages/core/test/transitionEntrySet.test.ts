import {
  createMachine,
  getMicrosteps,
  initialTransition
} from '../src/index.ts';
import {
  getInitialStateNodes,
  getTransitionEntrySet
} from '../src/graph/index.ts';

const ids = (nodes: readonly { id: string }[]) =>
  nodes.map((node) => node.id).sort();

describe('getTransitionEntrySet()', () => {
  const machine = createMachine({
    id: 'm',
    initial: 'outside',
    states: {
      outside: {
        on: {
          GO: { target: ['#m.p.r1.b', '#m.p.r2.d'] },
          ONE: { target: '#m.p.r1.b' },
          DEEP: { target: 'group' },
          HIST: { target: '#m.p.hist' }
        }
      },
      p: {
        type: 'parallel',
        on: {
          STAY: { target: '#m.p.r1.b' },
          REGION: { target: '#m.p.r1' },
          RESET: { target: '#m.p.r1.b', reenter: true }
        },
        states: {
          r1: {
            initial: 'a',
            states: { a: {}, b: { initial: 'leaf', states: { leaf: {} } } }
          },
          r2: { initial: 'c', states: { c: {}, d: {} } },
          hist: { type: 'history', target: 'r2.d' }
        }
      },
      group: {
        initial: '#deep',
        states: {
          nested: { initial: 'leaf', states: { leaf: { id: 'deep' } } }
        }
      }
    }
  });
  const transition = (source: string, event: string) =>
    machine.getStateNodeById(source).on[event][0];

  it('enters targets, their defaults, and untargeted parallel regions', () => {
    expect(ids(getTransitionEntrySet(transition('m.outside', 'ONE')))).toEqual([
      'm.p',
      'm.p.r1',
      'm.p.r1.b',
      'm.p.r1.b.leaf',
      'm.p.r2',
      'm.p.r2.c'
    ]);
  });

  it('does not enter the defaults of explicitly targeted regions', () => {
    expect(ids(getTransitionEntrySet(transition('m.outside', 'GO')))).toEqual([
      'm.p',
      'm.p.r1',
      'm.p.r1.b',
      'm.p.r1.b.leaf',
      'm.p.r2',
      'm.p.r2.d'
    ]);
  });

  it('enters the ancestors of deep initial targets', () => {
    expect(ids(getTransitionEntrySet(transition('m.outside', 'DEEP')))).toEqual(
      ['deep', 'm.group', 'm.group.nested']
    );
  });

  it('resolves history targets to their defaults', () => {
    expect(ids(getTransitionEntrySet(transition('m.outside', 'HIST')))).toEqual(
      ['m.p', 'm.p.r1', 'm.p.r1.a', 'm.p.r2', 'm.p.r2.d']
    );
  });

  it('narrows a non-reentering domain and widens a reentering one', () => {
    expect(ids(getTransitionEntrySet(transition('m.p', 'STAY')))).toEqual([
      'm.p.r1.b',
      'm.p.r1.b.leaf'
    ]);
    expect(ids(getTransitionEntrySet(transition('m.p', 'RESET')))).toEqual([
      'm.p',
      'm.p.r1',
      'm.p.r1.b',
      'm.p.r1.b.leaf',
      'm.p.r2',
      'm.p.r2.c'
    ]);
  });

  it('does not enter an active region that is the domain', () => {
    expect(ids(getTransitionEntrySet(transition('m.p', 'REGION')))).toEqual([
      'm.p.r1.a'
    ]);
  });

  it('matches the states a microstep enters', () => {
    const [snapshot] = initialTransition(machine);
    const [[next, , [taken]]] = getMicrosteps(machine, snapshot, {
      type: 'GO'
    });
    const entered = getTransitionEntrySet(taken);
    expect(ids(next.nodes)).toEqual(
      [...new Set([...ids(entered), 'm'])].sort()
    );
  });
});

describe('getInitialStateNodes()', () => {
  it('returns the initial configuration', () => {
    const machine = createMachine({
      id: 'm',
      initial: 'a',
      states: { a: { initial: 'x', states: { x: {} } }, b: {} }
    });
    expect(ids([...getInitialStateNodes(machine.root)])).toEqual([
      'm',
      'm.a',
      'm.a.x'
    ]);
  });
});

describe('resolved function transitions', () => {
  it('carry the reenter value the function returned', () => {
    const machine = createMachine({
      id: 'm',
      initial: 'a',
      states: {
        a: { on: { GO: () => ({ target: '#m.a', reenter: true }) } }
      }
    });
    const [snapshot] = initialTransition(machine);
    const [[, , [taken]]] = getMicrosteps(machine, snapshot, { type: 'GO' });
    expect(taken.reenter).toBe(true);
  });
});
