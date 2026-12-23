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

it('assigns bracketed locations without mutating earlier snapshots', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="scores" expr="[0, 0, 0]" />
        <data id="user" expr="({ name: 'a', list: [{ title: 'first' }] })" />
        <data id="index" expr="1" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="scores[index]" expr="5" />
          <assign location="user['name']" expr="'b'" />
          <assign location="user.list[0].title" expr="'updated'" />
          <assign location="scores[2]" expr="7" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context).toMatchObject({
    scores: [0, 5, 7],
    user: { name: 'b', list: [{ title: 'updated' }] },
    index: 1
  });
  expect(before.context.scores).toEqual([0, 0, 0]);
  expect(before.context.user).toEqual({
    name: 'a',
    list: [{ title: 'first' }]
  });
  actor.stop();
});

it('preserves array properties and sparse holes across bracket assignments', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="scores" expr="Array(3)" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="scores['label']" expr="'saved'" />
          <assign location="scores[1]" expr="5" />
          <assign location="scores['total']" expr="9" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO' });

  const scores = actor.getSnapshot().context.scores;
  expect(Array.isArray(scores)).toBe(true);
  expect(scores.length).toBe(3);
  expect(scores[1]).toBe(5);
  expect(scores.label).toBe('saved');
  expect(scores.total).toBe(9);
  expect(0 in scores).toBe(false);
  expect(2 in scores).toBe(false);
  actor.stop();
});

it('supports unicode identifiers and ECMAScript property keys in bracket locations', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="π" expr="0" />
        <data id="user" expr="({ 名前: 0 })" />
        <data id="flags" expr="({ true: 0, null: 0 })" />
        <data id="enabled" expr="true" />
        <data id="nothing" expr="null" />
        <data id="values" expr="({ name: 0 })" />
        <data id="key" expr="'name]'" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="user.名前" expr="1" />
          <assign location="flags[enabled]" expr="2" />
          <assign location="flags[nothing]" expr="3" />
          <assign location="values[key.replace(/]/g, '') /* ] */]" expr="4" />
          <assign location="values[\`name]\`.replace(']', '')]" expr="5" />
          <assign location="π" expr="6" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context['π']).toBe(6);
  expect(context.user['名前']).toBe(1);
  expect(context.flags['true']).toBe(2);
  expect(context.flags['null']).toBe(3);
  expect(context.values.name).toBe(5);
  actor.stop();
});

it('applies computed-key side effects to the next state without mutating earlier snapshots', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="scores" expr="[0, 0]" />
        <data id="indexes" expr="[1]" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="scores[indexes.pop()]" expr="5" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context).toEqual({
    scores: [0, 5],
    indexes: []
  });
  expect(before.context).toEqual({
    scores: [0, 0],
    indexes: [1]
  });
  actor.stop();
});

it('previews guarded finalizer assignments once without mutating earlier snapshots', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="scores" expr="[0, 0]" />
        <data id="cursor" expr="({ index: 0 })" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="scores[cursor.index++]" expr="7" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="scores[0] === 7" target="ok" />
        <transition event="error.execution" target="failed" />
      </state>
      <final id="ok" />
      <final id="failed" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context).toEqual({
    scores: [7, 0],
    cursor: { index: 1 }
  });
  expect(before.context).toEqual({
    scores: [0, 0],
    cursor: { index: 0 }
  });
  actor.stop();
});

it('does not apply rejected guarded finalizer previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="scores" expr="[0, 0]" />
        <data id="cursor" expr="({ index: 0 })" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="scores[cursor.index++]" expr="7" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="scores[0] === 99" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('running');
  expect(actor.getSnapshot().context).toEqual({
    scores: [0, 0],
    cursor: { index: 0 }
  });
  expect(before.context).toEqual({
    scores: [0, 0],
    cursor: { index: 0 }
  });
  actor.stop();
});

it('routes finalizer preview errors to error.execution without duplicating them', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="result" expr="null" />
        <data id="errors" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="result[0]" expr="1" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="false" target="handled" />
        <transition event="done.invoke.worker" cond="result === null" target="handled" />
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <state id="handled">
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <state id="failed">
        <transition event="error.execution">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().status).toBe('active');
  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.errors).toBe(1);
  actor.stop();
});

it('handles contextual identifiers before division in bracket locations', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="values" expr="({ 1: 0, 2: 0, 3: 0 })" />
        <data id="of" expr="2" />
        <data id="await" expr="4" />
        <data id="yield" expr="6" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="values[of / 2]" expr="10" />
          <assign location="values[await / 2]" expr="20" />
          <assign location="values[yield / 2]" expr="30" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context.values).toEqual({
    1: 10,
    2: 20,
    3: 30
  });
  actor.stop();
});

it('preserves reference aliases across datamodel roots on assignment', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="a" expr="({ n: 1 })" />
        <data id="b" expr="({ n: 1 })" />
        <data id="holder" expr="({ value: null })" />
        <data id="sameRoot" expr="false" />
        <data id="sameNested" expr="false" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="b" expr="a" />
          <assign location="sameRoot" expr="a === b" />
          <assign location="holder.value" expr="a" />
          <assign location="sameNested" expr="holder.value === a" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.a).toBe(context.b);
  expect(context.holder.value).toBe(context.a);
  expect(context.sameRoot).toBe(true);
  expect(context.sameNested).toBe(true);
  expect(before.context.a).not.toBe(before.context.b);
  expect(before.context.a).toEqual({ n: 1 });
  expect(before.context.holder).toEqual({ value: null });
  actor.stop();
});

it('assigns between cyclic graphs without overflowing or losing aliases', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="self" expr="(() => { const value = {}; value.next = value; return value; })()" />
        <data id="pair" expr="(() => { const first = {}, second = {}; first.next = second; second.next = first; return first; })()" />
        <data id="same" expr="false" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="self" expr="pair" />
          <assign location="same" expr="self === pair" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.same).toBe(true);
  expect(context.self).toBe(context.pair);
  expect(context.self.next.next).toBe(context.self);
  expect(before.context.self.next).toBe(before.context.self);
  expect(before.context.pair.next.next).toBe(before.context.pair);
  actor.stop();
});

it('isolates computed-key mutations to maps from earlier snapshots', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="map" expr="new Map([['a', 0]])" />
        <data id="values" expr="({ x: 0 })" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="values[(map.set('b', 1), 'x')]" expr="2" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context.map.get('b')).toBe(1);
  expect(actor.getSnapshot().context.values.x).toBe(2);
  expect(before.context.map.has('b')).toBe(false);
  actor.stop();
});

it('runs finalizer scripts before later assignments in guarded transitions', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="count" expr="0" />
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>count = 5;</script>
            <assign location="result" expr="count" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="true" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context).toEqual({ count: 5, result: 5 });
  actor.stop();
});

it('preserves exit-handler updates when guarded finalizers execute', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="scores" expr="[0, 0]" />
      </datamodel>
      <state id="running">
        <onexit>
          <assign location="scores[1]" expr="9" />
        </onexit>
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="scores[0]" expr="7" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="scores[0] === 7" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.scores).toEqual([7, 9]);
  expect(before.context.scores).toEqual([0, 0]);
  actor.stop();
});

it('blocks terminal completion when a guarded finalizer preview fails', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="result" expr="null" />
        <data id="errors" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="result[0]" expr="1" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === null" target="ok" />
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <final id="ok" />
      <final id="failed" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.errors).toBe(1);
  actor.stop();
});

it('rejects SCXML system variable roots in guarded finalizer previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="errors" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="_name" expr="'changed'" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="true" target="ok" />
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <final id="ok" />
      <final id="failed" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.errors).toBe(1);
  actor.stop();
});

it('preserves own properties on built-in datamodel values through scripts and assignments', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="cache" expr="Object.assign(new Map([['a', 1]]), { label: 'keep' })" />
        <data id="seen" expr="Object.assign(new Set(['x']), { tag: 'set' })" />
        <data id="at" expr="Object.assign(new Date('2024-01-02T03:04:05.000Z'), { note: 'date' })" />
        <data id="matcher" expr="Object.assign(/ab/gi, { kind: 'regexp' })" />
        <data id="values" expr="({ x: 0 })" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <script>
            cache.set('b', 2);
            seen.add('y');
            at.setUTCFullYear(2025);
            matcher.lastIndex = 2;
          </script>
          <assign location="values[(cache.set('c', 3), 'x')]" expr="2" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.cache).toBeInstanceOf(Map);
  expect(context.cache.get('a')).toBe(1);
  expect(context.cache.get('b')).toBe(2);
  expect(context.cache.get('c')).toBe(3);
  expect(context.cache.label).toBe('keep');
  expect(context.seen).toBeInstanceOf(Set);
  expect(context.seen.has('y')).toBe(true);
  expect(context.seen.tag).toBe('set');
  expect(context.at).toBeInstanceOf(Date);
  expect(context.at.getUTCFullYear()).toBe(2025);
  expect(context.at.note).toBe('date');
  expect(context.matcher).toBeInstanceOf(RegExp);
  expect(context.matcher.lastIndex).toBe(2);
  expect(context.matcher.kind).toBe('regexp');
  expect(context.values.x).toBe(2);
  expect(before.context.cache.has('b')).toBe(false);
  expect(before.context.seen.has('y')).toBe(false);
  expect(before.context.at.getUTCFullYear()).toBe(2024);
  expect(before.context.matcher.lastIndex).toBe(0);
  actor.stop();
});

it('includes finalizer scripts in guarded transition previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="count" expr="0" />
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>count = 5;</script>
            <assign location="result" expr="count" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 5" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context).toEqual({ count: 5, result: 5 });
  actor.stop();
});

it('includes conditional finalizer assignments in guarded transition previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="flag" expr="true" />
        <data id="result" expr="''" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <if cond="flag">
              <assign location="result" expr="'yes'" />
            </if>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 'yes'" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.result).toBe('yes');
  actor.stop();
});

it('suppresses finalizer side effects during guarded previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="sides" expr="0" />
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <raise event="SIDE" />
            <assign location="result" expr="1" />
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 1" target="ok" />
        <transition event="SIDE">
          <assign location="sides" expr="sides + 1" />
        </transition>
      </state>
      <state id="ok">
        <transition event="SIDE">
          <assign location="sides" expr="sides + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.sides).toBe(1);
  expect(actor.getSnapshot().context.result).toBe(1);
  actor.stop();
});

it('rejects assignment through shared prototype receivers', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="record" expr="({})" />
        <data id="errors" expr="0" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="record['__proto__'].polluted" expr="true" />
        </transition>
        <transition event="error.execution">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO' });

  expect(actor.getSnapshot().context.errors).toBe(1);
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  actor.stop();
});

it('resolves assign receivers before evaluating computed keys', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="user" expr="({ current: { n: 0 } })" />
        <data id="previous" expr="user.current" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="user.current[(user.current = { n: 9 }, 'n')]" expr="7" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.user.current.n).toBe(9);
  expect(context.previous.n).toBe(7);
  expect(context.user.current).not.toBe(context.previous);
  expect(before.context.user.current.n).toBe(0);
  expect(before.context.previous.n).toBe(0);
  actor.stop();
});

it('assigns own properties to built-in datamodel containers', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="cache" expr="new Map([['a', 1]])" />
        <data id="seen" expr="new Set(['x'])" />
        <data id="at" expr="new Date('2024-01-02T03:04:05.000Z')" />
        <data id="matcher" expr="/ab/gi" />
        <data id="holder" expr="({ cache: new Map([['b', 2]]) })" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="cache['label']" expr="'next'" />
          <assign location="seen['tag']" expr="'set'" />
          <assign location="at['note']" expr="'date'" />
          <assign location="matcher['kind']" expr="'regexp'" />
          <assign location="holder.cache['label']" expr="'nested'" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.cache).toBeInstanceOf(Map);
  expect(context.cache.get('a')).toBe(1);
  expect(context.cache.label).toBe('next');
  expect(context.seen).toBeInstanceOf(Set);
  expect(context.seen.has('x')).toBe(true);
  expect(context.seen.tag).toBe('set');
  expect(context.at).toBeInstanceOf(Date);
  expect(context.at.toISOString()).toBe('2024-01-02T03:04:05.000Z');
  expect(context.at.note).toBe('date');
  expect(context.matcher).toBeInstanceOf(RegExp);
  expect(context.matcher.source).toBe('ab');
  expect(context.matcher.flags).toBe('gi');
  expect(context.matcher.kind).toBe('regexp');
  expect(context.holder.cache).toBeInstanceOf(Map);
  expect(context.holder.cache.get('b')).toBe(2);
  expect(context.holder.cache.label).toBe('nested');
  expect(before.context.cache.label).toBeUndefined();
  expect(before.context.seen.tag).toBeUndefined();
  expect(before.context.at.note).toBeUndefined();
  expect(before.context.matcher.kind).toBeUndefined();
  expect(before.context.holder.cache.label).toBeUndefined();
  actor.stop();
});

it('preserves shared roots, self-cycles, and Map aliases through nested assignments', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="a" expr="({ n: 1 })" />
        <data id="b" expr="a" />
        <data id="self" expr="(() => { const value = { n: 1 }; value.self = value; return value; })()" />
        <data id="cache" expr="new Map([['a', 1]])" />
        <data id="copy" expr="cache" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="a.n" expr="2" />
          <assign location="self.n" expr="2" />
          <assign location="cache['label']" expr="'next'" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.a).toBe(context.b);
  expect(context.a.n).toBe(2);
  expect(context.b.n).toBe(2);
  expect(context.self.self).toBe(context.self);
  expect(context.self.self.n).toBe(2);
  expect(context.cache).toBe(context.copy);
  expect(context.cache).toBeInstanceOf(Map);
  expect(context.cache.get('a')).toBe(1);
  expect(context.cache.label).toBe('next');
  expect(before.context.a.n).toBe(1);
  expect(before.context.self.self).toBe(before.context.self);
  expect(before.context.cache.label).toBeUndefined();
  actor.stop();
});

it('resolves aliases inside expression-created containers before committing', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="a" expr="({ n: 1 })" />
        <data id="b" expr="null" />
        <data id="c" expr="null" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="b" expr="({ value: a })" />
          <assign location="c" expr="(() => { const value = { ref: a }; value.self = value; return value; })()" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const before = actor.getSnapshot();

  actor.send({ type: 'GO' });

  const context = actor.getSnapshot().context;
  expect(context.b.value).toBe(context.a);
  expect(context.c.ref).toBe(context.a);
  expect(context.c.self).toBe(context.c);
  expect(before.context.a).toEqual({ n: 1 });
  expect(before.context.b).toBeNull();
  expect(before.context.c).toBeNull();
  actor.stop();
});

it('does not run finalizer script host effects when guarded previews are rejected', () => {
  const calls: string[] = [];
  vi.stubGlobal('__scxmlFinalizeHost', () => calls.push('global'));
  const consoleLog = vi
    .spyOn(console, 'log')
    .mockImplementation(() => calls.push('console'));
  try {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
        <datamodel>
          <data id="count" expr="0" />
          <data id="result" expr="0" />
        </datamodel>
        <state id="running">
          <invoke id="worker">
            <content>
              <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
                <state id="working">
                  <transition event="FINISH" target="done" />
                </state>
                <final id="done" />
              </scxml>
            </content>
            <finalize>
              <script>
                globalThis.__scxmlFinalizeHost();
                console.log('finalize');
                hostCallback();
                count = 5;
              </script>
              <assign location="result" expr="count" />
            </finalize>
          </invoke>
          <transition event="done.invoke.worker" cond="false" target="ok" />
        </state>
        <final id="ok" />
      </scxml>
    `);
    const actor = createActor(machine, {
      input: { hostCallback: () => calls.push('callback') }
    }).start();
    const worker = actor.getSnapshot().children.worker;
    if (!worker) throw new Error('Expected the worker to be invoked');

    worker.send({ type: 'FINISH' });

    expect(actor.getSnapshot().value).toBe('running');
    expect(calls).toEqual([]);
    actor.stop();
  } finally {
    consoleLog.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('runs finalizer script host effects exactly once when a guarded transition commits', () => {
  const calls: string[] = [];
  vi.stubGlobal('__scxmlFinalizeHost', () => calls.push('global'));
  const consoleLog = vi
    .spyOn(console, 'log')
    .mockImplementation(() => calls.push('console'));
  try {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
        <datamodel>
          <data id="count" expr="0" />
          <data id="result" expr="0" />
        </datamodel>
        <state id="running">
          <invoke id="worker">
            <content>
              <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
                <state id="working">
                  <transition event="FINISH" target="done" />
                </state>
                <final id="done" />
              </scxml>
            </content>
            <finalize>
              <script>
                globalThis.__scxmlFinalizeHost();
                console.log('finalize');
                hostCallback();
                count = 5;
              </script>
              <assign location="result" expr="count" />
            </finalize>
          </invoke>
          <transition event="done.invoke.worker" cond="false" target="rejected" />
          <transition event="done.invoke.worker" cond="result === 5" target="ok" />
        </state>
        <final id="rejected" />
        <final id="ok" />
      </scxml>
    `);
    const actor = createActor(machine, {
      input: { hostCallback: () => calls.push('callback') }
    }).start();
    const worker = actor.getSnapshot().children.worker;
    if (!worker) throw new Error('Expected the worker to be invoked');

    worker.send({ type: 'FINISH' });

    expect(actor.getSnapshot().value).toBe('ok');
    expect(actor.getSnapshot().context.count).toBe(5);
    expect(actor.getSnapshot().context.result).toBe(5);
    expect(calls).toEqual(['global', 'console', 'callback']);
    actor.stop();
  } finally {
    consoleLog.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('keeps finalizer script declarations preview-local on rejected guards', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>function previewOnly() { return 1; }</script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="false" target="rejected" />
        <transition event="CHECK" cond="typeof previewOnly === 'function'" target="leaked" />
      </state>
      <state id="rejected" />
      <state id="leaked" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });
  expect(actor.getSnapshot().value).toBe('running');

  actor.send({ type: 'CHECK' });
  expect(actor.getSnapshot().value).toBe('running');
  actor.stop();
});

it('commits finalizer script declarations when a guarded transition executes', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>function committedOnly() { return 1; }</script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="true" target="handled" />
      </state>
      <state id="handled">
        <transition event="CHECK" cond="typeof committedOnly === 'function'" target="persisted" />
      </state>
      <state id="persisted" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });
  expect(actor.getSnapshot().value).toBe('handled');

  actor.send({ type: 'CHECK' });
  expect(actor.getSnapshot().value).toBe('persisted');
  actor.stop();
});

it('reports a failed finalizer once when a guarded preview falls back to an unguarded transition', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="errors" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>throw new Error('boom');</script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="false" target="guarded" />
        <transition event="done.invoke.worker" target="handled" />
      </state>
      <state id="guarded" />
      <state id="handled">
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <state id="failed">
        <transition event="error.execution">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.errors).toBe(1);
  actor.stop();
});

it('blocks event-keyed prototype traversal in assign locations', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="idle">
      <datamodel>
        <data id="record" expr="({})" />
        <data id="errors" expr="0" />
      </datamodel>
      <state id="idle">
        <transition event="GO">
          <assign location="record[_event.data.key].flag" expr="true" />
        </transition>
        <transition event="error.execution">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();

  actor.send({ type: 'GO', key: '__proto__' });

  expect(actor.getSnapshot().context.errors).toBe(1);
  expect(({} as Record<string, unknown>).flag).toBeUndefined();
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  actor.stop();
});

it('supports typed arrays and buffers during guarded finalizer previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>
              var buffer = new ArrayBuffer(2);
              var view = new DataView(buffer);
              view.setUint8(0, 6);
              result = new Uint8Array(buffer)[0];
            </script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 6" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.result).toBe(6);
  actor.stop();
});

it('blocks host global, Function, and prototype access from guarded previews', () => {
  const host = globalThis as Record<string, unknown>;
  delete host.hostLeakViaThis;
  delete host.__scxmlPreviewEscape;
  delete (Object.prototype as Record<string, unknown>).previewPolluted;
  try {
    const machine = createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
        <state id="running">
          <invoke id="worker">
            <content>
              <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
                <state id="working">
                  <transition event="FINISH" target="done" />
                </state>
                <final id="done" />
              </scxml>
            </content>
            <finalize>
              <script>
                this.hostLeakViaThis = 1;
                Object.constructor('globalThis.__scxmlPreviewEscape = 1')();
                Object.prototype.previewPolluted = 1;
              </script>
            </finalize>
          </invoke>
          <transition event="done.invoke.worker" cond="false" target="rejected" />
        </state>
        <final id="rejected" />
      </scxml>
    `);
    const actor = createActor(machine).start();
    const worker = actor.getSnapshot().children.worker;
    if (!worker) throw new Error('Expected the worker to be invoked');

    worker.send({ type: 'FINISH' });

    expect(actor.getSnapshot().value).toBe('running');
    expect(host.hostLeakViaThis).toBeUndefined();
    expect(host.__scxmlPreviewEscape).toBeUndefined();
    expect(
      (Object.prototype as Record<string, unknown>).previewPolluted
    ).toBeUndefined();
    actor.stop();
  } finally {
    delete host.hostLeakViaThis;
    delete host.__scxmlPreviewEscape;
    delete (Object.prototype as Record<string, unknown>).previewPolluted;
  }
});

it('preserves datamodel computation function results during guarded previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="calculate" expr="() => 5" />
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>result = calculate();</script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 5" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.result).toBe(5);
  actor.stop();
});

it('uses preview-local script declarations in finalizer expressions and guards', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>function computeForPreview() { return 6; }</script>
            <assign location="result" expr="computeForPreview()" />
          </finalize>
        </invoke>
        <transition
          event="done.invoke.worker"
          cond="result === 6 &amp;&amp; computeForPreview() === 6"
          target="ok"
        />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.result).toBe(6);
  actor.stop();
});

it('collects comma-separated and destructured var bindings in guarded previews', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="result" expr="0" />
      </datamodel>
      <state id="running">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <script>
              var first = 2, second = 3;
              var { left: alias, right } = { left: 4, right: 5 }, [third, fourth] = [6, 7];
              result = first + second + alias + right + third + fourth;
            </script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="result === 27" target="ok" />
      </state>
      <final id="ok" />
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('ok');
  expect(actor.getSnapshot().context.result).toBe(27);
  actor.stop();
});

it('reports a distinct committed finalizer error after a suppressed preview failure', () => {
  const machine = createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="running">
      <datamodel>
        <data id="items" expr="null" />
        <data id="errors" expr="0" />
      </datamodel>
      <state id="running">
        <onexit><assign location="items" expr="([])" /></onexit>
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="working">
              <state id="working">
                <transition event="FINISH" target="done" />
              </state>
              <final id="done" />
            </scxml>
          </content>
          <finalize>
            <assign location="items[0]" expr="1" />
            <script>throw new Error('committed failure');</script>
          </finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="false" target="guarded" />
        <transition event="done.invoke.worker" target="handled" />
      </state>
      <state id="guarded" />
      <state id="handled">
        <transition event="error.execution" target="failed">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
      <state id="failed">
        <transition event="error.execution">
          <assign location="errors" expr="errors + 1" />
        </transition>
      </state>
    </scxml>
  `);
  const actor = createActor(machine).start();
  const worker = actor.getSnapshot().children.worker;
  if (!worker) throw new Error('Expected the worker to be invoked');

  worker.send({ type: 'FINISH' });

  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.errors).toBe(2);
  actor.stop();
});
