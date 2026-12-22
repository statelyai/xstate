import { createActor } from 'xstate';
import { createMachineFromSCXML } from '../src/index.ts';

it('runs transition content against post-exit context before entering ancestors', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel><data id="count" expr="0" /></datamodel>
      <state id="idle">
        <onexit><assign location="count" expr="2" /><log expr="'exit'" /></onexit>
        <transition event="GO" target="child">
          <assign location="count" expr="count + 1" /><log expr="count" />
        </transition>
      </state>
      <state id="parent" initial="child">
        <onentry><log expr="'parent:' + count" /></onentry>
        <state id="child"><onentry><log expr="'child:' + count" /></onentry></state>
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context.count).toBe(3);
  expect(trace).toEqual(['exit', 3, 'parent:3', 'child:3']);
  actor.stop();
});

it('executes mixed targetless and targeted parallel content once in document order', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="active">
      <datamodel><data id="count" expr="0" /></datamodel>
      <parallel id="active">
        <state id="left">
          <transition event="GO"><assign location="count" expr="count + 1" /><log expr="'left:' + count" /></transition>
        </state>
        <state id="right" initial="before">
          <state id="before">
            <onexit><log expr="'exit'" /></onexit>
            <transition event="GO" target="after"><assign location="count" expr="count + 1" /><log expr="'right:' + count" /></transition>
          </state>
          <state id="after"><onentry><log expr="'entry:' + count" /></onentry></state>
        </state>
      </parallel>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().value).toEqual({
    active: { left: {}, right: 'after' }
  });
  expect(actor.getSnapshot().context.count).toBe(2);
  expect(trace).toEqual(['exit', 'left:1', 'right:2', 'entry:2']);
  actor.stop();
});

it('preserves the SCXML entry order for internal and external resets', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="parent">
      <state id="parent">
        <onentry><log expr="'parent:entry'" /></onentry>
        <onexit><log expr="'parent:exit'" /></onexit>
        <initial><transition target="child"><log expr="'initial'" /></transition></initial>
        <transition event="INTERNAL_RESET" type="internal" target="child"><log expr="'internal'" /></transition>
        <state id="child">
          <onentry><log expr="'child:entry'" /></onentry>
          <onexit><log expr="'child:exit'" /></onexit>
          <transition event="EXTERNAL_RESET" target="parent"><log expr="'external'" /></transition>
        </state>
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();

  try {
    trace.length = 0;
    actor.send({ type: 'INTERNAL_RESET' });
    expect(trace).toEqual(['child:exit', 'internal', 'child:entry']);

    trace.length = 0;
    actor.send({ type: 'EXTERNAL_RESET' });
    expect(trace).toEqual([
      'child:exit',
      'parent:exit',
      'external',
      'parent:entry',
      'initial',
      'child:entry'
    ]);
    expect(actor.getSnapshot().value).toEqual({ parent: 'child' });
  } finally {
    actor.stop();
  }
});

it('runs history-target content before entry and keeps history-default content after parent entry', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="off">
      <state id="off">
        <onexit><log expr="'off:exit'" /></onexit>
        <transition event="RESTORE" target="history"><log expr="'restore'" /></transition>
      </state>
      <state id="active">
        <onentry><log expr="'active:entry'" /></onentry>
        <initial><transition target="b"><log expr="'initial'" /></transition></initial>
        <transition event="LEAVE" target="off" />
        <history id="history" type="deep"><transition target="a"><log expr="'default'" /></transition></history>
        <state id="a"><onentry><log expr="'a:entry'" /></onentry><transition event="NEXT" target="b" /></state>
        <state id="b"><onentry><log expr="'b:entry'" /></onentry></state>
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();

  actor.send({ type: 'RESTORE' });
  expect(trace).toEqual([
    'off:exit',
    'restore',
    'active:entry',
    'default',
    'a:entry'
  ]);
  actor.send({ type: 'NEXT' });
  actor.send({ type: 'LEAVE' });
  trace.length = 0;
  actor.send({ type: 'RESTORE' });

  expect(actor.getSnapshot().value).toEqual({ active: 'b' });
  expect(trace).toEqual(['off:exit', 'restore', 'active:entry', 'b:entry']);
  actor.stop();
});

it('runs initial transition content before the history default it selects', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="parent">
      <state id="parent">
        <onentry><log expr="'parent:entry'" /></onentry>
        <initial><transition target="history"><log expr="'initial'" /></transition></initial>
        <history id="history"><transition target="child"><log expr="'history'" /></transition></history>
        <state id="child"><onentry><log expr="'child:entry'" /></onentry></state>
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();

  try {
    expect(actor.getSnapshot().value).toEqual({ parent: 'child' });
    expect(trace).toEqual([
      'parent:entry',
      'initial',
      'history',
      'child:entry'
    ]);
  } finally {
    actor.stop();
  }
});

it('checks transition availability without executing SCXML content', () => {
  const trace: unknown[] = [];
  const probe = vi.fn();
  vi.stubGlobal('__scxmlCanProbe', probe);
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel><data id="count" expr="0" /></datamodel>
      <state id="idle">
        <transition event="GO"><script>globalThis.__scxmlCanProbe()</script><assign location="count" expr="count + 1" /><log expr="count" /></transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();
  try {
    const before = actor.getSnapshot();
    expect(before.can({ type: 'GO' })).toBe(true);
    expect(before.can({ type: 'GO' })).toBe(true);
    expect(before.context.count).toBe(0);
    expect(trace).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().context.count).toBe(1);
    expect(trace).toEqual([1]);
    expect(probe).toHaveBeenCalledTimes(1);
  } finally {
    actor.stop();
    vi.unstubAllGlobals();
  }
});

it('isolates script mutations from prior snapshots while preserving aliases, cycles and functions', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="graph" expr="(() => { const value = { items: [], sparse: Array(3), fn: () => 1 }; value.self = value; return value; })()" />
        <data id="alias" expr="graph" />
      </datamodel>
      <state id="idle"><transition event="GO"><script>graph.items.push('item')</script></transition></state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const after = actor.getSnapshot();
  expect(before.context.graph.items).toEqual([]);
  expect(after.context.graph.items).toEqual(['item']);
  expect(after.context.alias).toBe(after.context.graph);
  expect(after.context.graph.self).toBe(after.context.graph);
  expect(after.context.graph.fn()).toBe(1);
  expect(after.context.graph.sparse.length).toBe(3);
  expect(0 in after.context.graph.sparse).toBe(false);
  expect(before.context.graph).not.toBe(after.context.graph);
  actor.stop();
});

it('evaluates In during transition content after exits and before entry', () => {
  const trace: unknown[] = [];
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="container">
      <state id="container" initial="a">
        <state id="a"><transition event="GO" target="b"><log expr="In('a')" /><log expr="In('b')" /><log expr="In('container')" /></transition></state>
        <state id="b" />
      </state>
    </scxml>
  `);
  const actor = createActor(machine, {
    logger: (value) => trace.push(value)
  }).start();
  actor.send({ type: 'GO' });
  expect(trace).toEqual([false, false, true]);
  actor.stop();
});

it.each([
  ["In('left') && count > 5", 'rejected'],
  ["In('left') && In('right')", 'accepted'],
  ["In('other') || count == 0", 'accepted'],
  ["!In('left') || count == 0", 'accepted'],
  ["!In('other') && count > 5", 'rejected'],
  ["In('left') == false", 'rejected']
])('evaluates the whole condition %s', (cond, expected) => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="active">
      <datamodel><data id="count" expr="0" /></datamodel>
      <parallel id="active">
        <transition event="GO" cond="${cond.replaceAll('&', '&amp;')}" target="accepted" />
        <transition event="GO" target="rejected" />
        <state id="left" />
        <state id="right" />
      </parallel>
      <state id="accepted" />
      <state id="rejected" />
      <state id="other" />
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().value).toBe(expected);
  actor.stop();
});

it.each(["In('b')", "In('b') && count == 0", "count == 0 && In('b')"])(
  'checks eventless condition %s against the state just entered',
  (cond) => {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="a">
        <datamodel><data id="count" expr="0" /></datamodel>
        <state id="a"><transition event="GO" target="b" /></state>
        <state id="b"><transition cond="${cond.replaceAll('&', '&amp;')}" target="c" /></state>
        <state id="c" />
      </scxml>
    `);
    const actor = createActor(machine).start();

    actor.send({ type: 'GO' });

    expect(actor.getSnapshot().value).toBe('c');
    actor.stop();
  }
);
