import { createActor } from 'xstate';
import { createMachineFromSCXML } from '../src/index.ts';

function start(assignments: string, data = '') {
  return createActor(
    createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="editing">
      <datamodel>
        <data id="scores" expr="[0, , 0]"/>
        <data id="user" expr="({ name: 'a', items: [{}] })"/>
        <data id="cursor" expr="({ index: 0 })"/>
        ${data}
      </datamodel>
      <state id="editing">
        <transition event="GO">${assignments}</transition>
        <transition event="SAVE">
          <assign location="user.name" expr="_event.data.cursor.index"/>
        </transition>
        <transition event="error.execution" target="failed"/>
      </state>
      <final id="failed"/>
    </scxml>
  `)
  ).start();
}

it('updates the datamodel in document order without changing earlier snapshots (#6081)', () => {
  const actor = start(`
    <assign location="scores[1]" expr="5"/>
    <assign location="user['name']" expr="'b'"/>
    <assign location="user.items[cursor.index++]['a.b]']" expr="scores[1]"/>
    <assign location="scores[cursor.index + 1]" expr="8"/>
  `);
  const before = actor.getSnapshot();
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context).toEqual({
    scores: [0, 5, 8],
    user: { name: 'b', items: [{ 'a.b]': 5 }] },
    cursor: { index: 1 }
  });
  expect(before.context.user).toEqual({ name: 'a', items: [{}] });
  expect(before.context.cursor.index).toBe(0);
  expect(1 in before.context.scores).toBe(false);
  actor.stop();
});

it('preserves holes, named array properties and shared references', () => {
  const actor = start(`
    <assign location="user.copy" expr="scores"/>
    <assign location="scores['label']" expr="'points'"/>
    <assign location="user.copy[2]" expr="7"/>
  `);
  actor.send({ type: 'GO' });
  const { scores, user } = actor.getSnapshot().context;
  expect(scores).toBe(user.copy);
  expect(scores.label).toBe('points');
  expect(scores[2]).toBe(7);
  expect(1 in scores).toBe(false);
  actor.stop();
});

it.each([
  'scores[',
  'scores[0]extra',
  'user.missing[0]',
  'user[0].name',
  'user.toString.name',
  "user['__proto__'].name",
  "_event['data']",
  'scores[unknownKey]'
])('raises error.execution and stops the block for %s', (location) => {
  const actor = start(`
    <assign location="${location}" expr="1"/>
    <assign location="user.name" expr="'skipped'"/>
  `);
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.user.name).toBe('a');
  actor.stop();
});

it.each([
  ['scores[cursor.index++]', 'ok'],
  ['scores[missing]', 'failed']
])('handles %s in a guarded finalizer', (location, expected) => {
  const actor = createActor(
    createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="waiting">
      <datamodel><data id="scores" expr="[0]"/><data id="cursor" expr="({ index: 0 })"/></datamodel>
      <state id="waiting">
        <invoke id="worker">
          <content>
            <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" initial="busy">
              <state id="busy"><transition event="END" target="done"/></state>
              <final id="done"/>
            </scxml>
          </content>
          <finalize><assign location="${location}" expr="7"/></finalize>
        </invoke>
        <transition event="done.invoke.worker" cond="scores[0] === 7" target="ok"/>
        <transition event="error.execution" target="failed"/>
      </state>
      <final id="ok"/>
      <final id="failed"/>
    </scxml>
  `)
  ).start();
  const before = actor.getSnapshot();
  before.children.worker!.send({ type: 'END' });
  expect(actor.getSnapshot().value).toBe(expected);
  expect(actor.getSnapshot().context.cursor.index).toBe(
    expected === 'ok' ? 1 : 0
  );
  expect(before.context).toEqual({ scores: [0], cursor: { index: 0 } });
  actor.stop();
});

it.each(['scores[++index]', 'scores[index += 1]'])(
  'keeps the counter update in %s',
  (location) => {
    const actor = start(
      `<assign location="${location}" expr="index + 6"/>
       <assign location="user.name" expr="index"/>`,
      '<data id="index" expr="0"/>'
    );
    const before = actor.getSnapshot();
    actor.send({ type: 'GO' });
    const { index, scores, user } = actor.getSnapshot().context;
    expect(index).toBe(1);
    expect(scores[1]).toBe(7);
    expect(user.name).toBe(1);
    expect(before.context.index).toBe(0);
    actor.stop();
  }
);

it.each([
  ['cursor.index++', 0],
  ['scores.push(1)', 4],
  ["scores['push'](1)", 4],
  ["scores[['push'][0]](1)", 4],
  ['([scores[0], cursor.index] = [1, 2]).length', 2],
  ['({ a: scores[0], ...cursor.rest } = { a: 1 }).a', 1],
  ['delete cursor?.index', true],
  ['delete cursor.index', true]
])('preserves earlier snapshots when evaluating %s', (expr, value) => {
  const actor = start(`<assign location="user.name" expr="${expr}"/>`);
  const before = actor.getSnapshot();
  const { cursor, scores } = before.context;
  actor.send({ type: 'GO' });
  const after = actor.getSnapshot().context;
  expect(after.user.name).toBe(value);
  expect([after.cursor, after.scores]).not.toEqual([cursor, scores]);
  expect(before.context.cursor).toEqual({ index: 0 });
  expect(before.context.scores).toHaveLength(3);
  actor.stop();
});

it('discards the mutations of a failed assignment', () => {
  const actor = start(`
    <assign location="cursor.index" expr="1"/>
    <assign location="user.items[cursor.index++].name" expr="1"/>
  `);
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.cursor.index).toBe(1);
  actor.stop();
});

it('discards a computed array method call of a failed assignment', () => {
  const actor = start(`
    <assign location="scores[0]" expr="1"/>
    <assign location="user[(scores['push'](1), 'missing')].n" expr="1"/>
  `);
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.scores).toHaveLength(3);
  expect(before.scores).toHaveLength(3);
  actor.stop();
});

it.each([
  ['list.indexOf(list.pop())', -1],
  ['rows[cursor.index].indexOf(rows[cursor.index].pop())', -1],
  ['list.concat(list.push(3)).length', 4]
])('reads one version of the data in %s', (expr, value) => {
  const actor = start(
    `<assign location="user.name" expr="${expr}"/>`,
    '<data id="list" expr="[1, 2]"/><data id="rows" expr="[[1, 2]]"/>'
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.user.name).toBe(value);
  expect(before.list).toEqual([1, 2]);
  expect(before.rows).toEqual([[1, 2]]);
  actor.stop();
});

it.each([
  ['delete box?.child.n', 'null', true],
  ['delete box?.child.n', '({ child: { n: 1 } })', true],
  ['list.indexOf([list][0].pop())', 'null', -1],
  ['[list][0].indexOf(list.pop())', 'null', -1],
  ['(list.forEach((_, i) => { list[i]++; }), list[0])', 'null', 2]
])(
  'evaluates %s with ECMAScript semantics when box is %s',
  (expr, box, value) => {
    const actor = start(
      `<assign location="user.name" expr="${expr.replace('=>', '=&gt;')}"/>`,
      `<data id="list" expr="[1, 2]"/><data id="box" expr="${box}"/>`
    );
    const before = actor.getSnapshot().context;
    const boxBefore = structuredClone(before.box);
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().context.user.name).toBe(value);
    expect(before.list).toEqual([1, 2]);
    expect(before.box).toEqual(boxBefore);
    actor.stop();
  }
);

it('raises error.execution when an optional chain reaches a missing child', () => {
  const actor = start(
    '<assign location="user.name" expr="delete box?.child.n"/>',
    '<data id="box" expr="({})"/>'
  );
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  actor.stop();
});

it.each([
  ['box.arr.pop()', 2, 1],
  ['false &amp;&amp; box.arr.pop()', false, 0]
])('invokes getters only when %s reaches them', (expr, value, count) => {
  const reads = { count: 0 };
  const box = {
    items: [1, 2],
    other: [3, 4],
    get arr() {
      return reads.count++ ? this.other : this.items;
    }
  };
  const actor = start(
    `<assign location="box" expr="_event.data.box"/>
     <assign location="user.name" expr="${expr}"/>
     <assign location="user.reads" expr="_event.data.reads.count"/>`,
    '<data id="box"/>'
  );
  actor.send({ type: 'GO', box, reads });
  expect(actor.getSnapshot().context.user.name).toBe(value);
  expect(actor.getSnapshot().context.user.reads).toBe(count);
  expect(box.items).toEqual([1, 2]);
  actor.stop();
});

it('keeps the identity of data that a mutating expression does not mention', () => {
  const actor = start('<assign location="user.name" expr="cursor.index++"/>');
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const after = actor.getSnapshot().context;
  expect(after.cursor.index).toBe(1);
  expect(after.scores).toBe(before.scores);
  expect(after.user.items).toBe(before.user.items);
  actor.stop();
});

it('assigns through a getter that reads the data model object', () => {
  const actor = start(
    '<assign location="box.first.n" expr="5"/>',
    '<data id="box" expr="({ items: [{ n: 0 }], get first() { return this.items[0]; } })"/>'
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const { box } = actor.getSnapshot().context;
  expect(box.first.n).toBe(5);
  expect(box.items[0].n).toBe(5);
  expect(before.box.first.n).toBe(0);
  actor.stop();
});

it.each([
  '({ get child() { return c; } })',
  '({ c, get child() { return c; } })'
])(
  'raises error.execution when a getter keeps returning the original: %s',
  (box) => {
    const actor = start(
      '<assign location="box.child.n" expr="5"/>',
      `<data id="box" expr="((c) => ${box})({ n: 0 })"/>`.replace('=>', '=&gt;')
    );
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().value).toBe('failed');
    expect(actor.getSnapshot().context.box.child.n).toBe(0);
    actor.stop();
  }
);

it.each([
  ['a getter returns the original', 'box.child.n', '5'],
  ['a field has no setter', 'box.c.fixed', '5'],
  ['a setter throws', 'box.c.checked', '5'],
  ['an array length is invalid', 'box.c.list.length', '-1']
])('keeps shared references and data when %s', (_, location, expr) => {
  const actor = start(
    `<assign location="box.tag" expr="1"/>
       <assign location="${location}" expr="${expr}"/>`,
    `<data id="box" expr="((c) =&gt; ({ c, get child() { return c; } }))({
         n: 0,
         list: [1],
         get fixed() { return 1; },
         set checked(value) { this.n = value; throw new Error('invalid'); }
       })"/>
       <data id="alias" expr="box.c"/>
       <data id="list" expr="box.c.list"/>`
  );
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  const { box, alias, list } = actor.getSnapshot().context;
  expect(box.tag).toBe(1);
  expect(box.c).toBe(alias);
  expect(box.c.list).toBe(list);
  expect(box.c.n).toBe(0);
  actor.stop();
});

it('discards the changes of a setter that throws on an object assigned earlier', () => {
  const actor = start(
    `<assign location="box.tag" expr="1"/>
     <assign location="box.checked" expr="5"/>`,
    `<data id="box" expr="({ n: 0, set checked(value) { this.n = value; throw new Error('invalid'); } })"/>`
  );
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().value).toBe('failed');
  expect(actor.getSnapshot().context.box.n).toBe(0);
  expect(actor.getSnapshot().context.box.tag).toBe(1);
  actor.stop();
});

it('assigns to a plain object with a custom Symbol.toStringTag', () => {
  const actor = start(
    `<assign location="box.n" expr="1"/>
     <assign location="box.child['n']" expr="2"/>`,
    `<data id="box" expr="({ [Symbol.toStringTag]: 'Box', n: 0, child: { [Symbol.toStringTag]: 'Child', n: 0 } })"/>`
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const { box } = actor.getSnapshot().context;
  expect([box.n, box.child.n]).toEqual([1, 2]);
  expect(box[Symbol.toStringTag]).toBe('Box');
  expect([before.box.n, before.box.child.n]).toEqual([0, 0]);
  actor.stop();
});

it.each([
  ['() => a', 'box().pop()'],
  ['({ get arr() { return a; } })', 'box.arr.pop()']
])(
  'raises error.execution in development when the array returned by %s is mutated',
  (box, expr) => {
    const actor = start(
      `<assign location="user.name" expr="${expr}"/>`,
      `<data id="list" expr="[1, 2]"/><data id="box" expr="((a) => ${box})(list)"/>`.replace(
        /=>/g,
        '=&gt;'
      )
    );
    const before = actor.getSnapshot().context;
    actor.send({ type: 'GO' });
    expect(actor.getSnapshot().value).toBe('failed');
    expect(before.list).toEqual([1, 2]);
    actor.stop();
  }
);

it('does not copy unrelated data', () => {
  const actor = start(
    `<assign location="user.name" expr="box.get()"/>
     <assign location="scores[0]" expr="metadata.version"/>`,
    `<data id="box" expr="new (class { #n = 3; get() { return this.#n; } })()"/>
     <data id="metadata" expr="Object.defineProperty({ [Symbol.for('tag')]: 'a' }, 'version', { value: 1 })"/>`
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const after = actor.getSnapshot().context;
  expect(after.user.name).toBe(3);
  expect(after.scores[0]).toBe(1);
  expect(after.box).toBe(before.box);
  expect(after.metadata).toBe(before.metadata);
  expect(after.cursor).toBe(before.cursor);
  actor.stop();
});

it('keeps non-enumerable and symbol-keyed fields of the assigned object', () => {
  const actor = start(
    '<assign location="metadata.name" expr="1"/>',
    `<data id="metadata" expr="Object.defineProperty({ [Symbol.for('tag')]: 'a' }, 'version', { value: 1 })"/>`
  );
  actor.send({ type: 'GO' });
  const { metadata } = actor.getSnapshot().context;
  expect(metadata.name).toBe(1);
  expect(metadata.version).toBe(1);
  expect(Object.keys(metadata)).toEqual(['name']);
  expect(metadata[Symbol.for('tag')]).toBe('a');
  actor.stop();
});

it('updates every reference to an assigned object', () => {
  const actor = start(`
    <assign location="user.self" expr="({ user })"/>
    <assign location="user.items[0].name" expr="'b'"/>
    <assign location="cursor.item" expr="user.items[0]"/>
    <assign location="cursor.item.name" expr="'c'"/>
  `);
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const { user, cursor } = actor.getSnapshot().context;
  expect(user.self.user).toBe(user);
  expect(user.items[0]).toBe(cursor.item);
  expect(user.items[0].name).toBe('c');
  expect(before.user).toEqual({ name: 'a', items: [{}] });
  actor.stop();
});

it('assigns through an object created by a computed key', () => {
  const actor = start(
    `<assign location="user.items[(user.items.push({}), 1)].name" expr="'b'"/>`
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.user.items).toEqual([{}, { name: 'b' }]);
  expect(before.user.items).toEqual([{}]);
  actor.stop();
});

it('assigns to a symbol key', () => {
  const actor = start(
    '<assign location="user[key]" expr="3"/>',
    `<data id="key" expr="Symbol.for('n')"/>`
  );
  actor.send({ type: 'GO' });
  const { user } = actor.getSnapshot().context;
  expect(user[Symbol.for('n')]).toBe(3);
  expect(Object.keys(user)).toEqual(['name', 'items']);
  actor.stop();
});

it.each([
  ["Object(Symbol.for('n'))", Symbol.for('n')],
  ["({ [Symbol.toPrimitive]: () => Symbol.for('n') })", Symbol.for('n')],
  ['({ [Symbol.toPrimitive]: (hint) => hint })', 'string'],
  ["({ toString: () => 'n', valueOf: () => 'other' })", 'n']
])('converts the computed key %s like ECMAScript', (key, property) => {
  const actor = start(
    '<assign location="user[key]" expr="3"/>',
    `<data id="key" expr="${key.replace(/=>/g, '=&gt;')}"/>`
  );
  actor.send({ type: 'GO' });
  const { user } = actor.getSnapshot().context;
  expect(actor.getSnapshot().value).toBe('editing');
  expect(user[property]).toBe(3);
  expect(Reflect.ownKeys(user)).toEqual(['name', 'items', property]);
  actor.stop();
});

it('keeps foreach items aligned with the array', () => {
  const actor = start(
    `<foreach array="rows" item="item" index="i">
       <assign location="user.same" expr="(user.same ?? true) &amp;&amp; item === rows[i]"/>
     </foreach>`,
    '<data id="rows" expr="[{}, {}, {}]"/><data id="item"/><data id="i"/>'
  );
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.user.same).toBe(true);
  actor.stop();
});

it.each([
  ['item.n', 'i'],
  ['item.n', '(item.count = i, i)'],
  ['item.n', '(rows.reverse(), i)']
])(
  'keeps foreach items aligned with repeated references for %s = %s',
  (location, expr) => {
    const actor = start(
      `<foreach array="rows" item="item" index="i">
         <assign location="user.same" expr="(user.same ?? true) &amp;&amp; item === rows[i]"/>
         <assign location="${location}" expr="${expr}"/>
       </foreach>`,
      `<data id="rows" expr="((shared) =&gt; [shared, shared])({ n: -1 })"/>
       <data id="item"/><data id="i"/>`
    );
    const before = actor.getSnapshot().context;
    actor.send({ type: 'GO' });
    const { rows, user } = actor.getSnapshot().context;
    expect(user.same).toBe(true);
    expect(rows[0]).toBe(rows[1]);
    expect(rows[1].n).toBe(1);
    expect(before.rows[0]).toEqual({ n: -1 });
    actor.stop();
  }
);

it('keeps the items of an outer foreach aligned with copies made in an inner one', () => {
  const actor = start(
    `<foreach array="rows" item="item" index="i">
       <foreach array="[1, 2]" item="step">
         <assign location="item.n" expr="item.n + step"/>
       </foreach>
     </foreach>`,
    `<data id="rows" expr="((shared) =&gt; [shared, shared])({ n: 0 })"/>
     <data id="item"/><data id="i"/><data id="step"/>`
  );
  actor.send({ type: 'GO' });
  const { rows } = actor.getSnapshot().context;
  expect(rows).toEqual([{ n: 6 }, { n: 6 }]);
  expect(rows[0]).toBe(rows[1]);
  actor.stop();
});

it('reads unrelated data at most once per loop', () => {
  let reads = 0;
  const rows = Array.from(
    { length: 50 },
    () =>
      new Proxy(
        {},
        {
          ownKeys: () => {
            reads++;
            return [];
          }
        }
      )
  );
  const actor = createActor(
    createMachineFromSCXML(`
      <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="a">
        <datamodel><data id="rows"/><data id="item"/><data id="stats" expr="({ count: 0 })"/></datamodel>
        <state id="a">
          <transition event="GO">
            <foreach array="rows" item="item"><assign location="stats.count" expr="stats.count + 1"/></foreach>
          </transition>
        </state>
      </scxml>
    `),
    { input: { rows } }
  ).start();
  reads = 0;
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.stats.count).toBe(50);
  expect(reads).toBeLessThanOrEqual(rows.length);
  actor.stop();
});

it('does not change data already sent in an event', () => {
  const actor = start(`
    <assign location="cursor.index" expr="1"/>
    <send event="SAVE" target="#_internal"><param name="cursor" expr="cursor"/></send>
    <assign location="cursor.index" expr="2"/>
  `);
  actor.send({ type: 'GO' });
  const { cursor, user } = actor.getSnapshot().context;
  expect(cursor.index).toBe(2);
  expect(user.name).toBe(1);
  actor.stop();
});

it('isolates a second mutation through an ancestor of an earlier write', () => {
  const actor = start(
    '<assign location="user.name" expr="(cursor.index++, box.list.push(2))"/>',
    '<data id="box" expr="({ cursor, list: [1] })"/>'
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  const after = actor.getSnapshot().context;
  expect(after.box.cursor).toBe(after.cursor);
  expect(after.box.list).toEqual([1, 2]);
  expect(before.box.list).toEqual([1]);
  actor.stop();
});

it('keeps aliases added after an expression in the same block', () => {
  const actor = start(`
    <assign location="user.tag" expr="1"/>
    <assign location="cursor.index" expr="(1)"/>
    <assign location="user.copy" expr="scores"/>
    <assign location="scores[0]" expr="9"/>
  `);
  actor.send({ type: 'GO' });
  const { user, scores } = actor.getSnapshot().context;
  expect(user.copy).toBe(scores);
  expect(scores[0]).toBe(9);
  actor.stop();
});

it('indexes unchanged branches only once across repeated writes', () => {
  let reads = 0;
  const rows = Array.from(
    { length: 100 },
    () =>
      new Proxy(
        {},
        {
          ownKeys: () => {
            reads++;
            return [];
          }
        }
      )
  );
  const actor = createActor(
    createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="a">
      <datamodel><data id="rows"/><data id="stats" expr="({ count: 0 })"/></datamodel>
      <state id="a">
        <transition event="GO"><assign location="stats.count" expr="stats.count + 1"/></transition>
      </state>
    </scxml>
  `),
    { input: { rows } }
  ).start();
  reads = 0;
  for (let i = 0; i < 20; i++) actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.stats.count).toBe(20);
  expect(reads).toBeLessThanOrEqual(rows.length);
  actor.stop();
});

it('preserves aliases across later writes through another branch', () => {
  const actor = start(
    '<assign location="cursor.index" expr="cursor.index + 1"/>',
    '<data id="links" expr="[{nested:{cursor}}]"/>'
  );
  for (let i = 0; i < 3; i++) {
    const before = actor.getSnapshot().context;
    actor.send({ type: 'GO' });
    const after = actor.getSnapshot().context;
    expect(after.links[0].nested.cursor).toBe(after.cursor);
    expect(before.links[0].nested.cursor.index).toBe(i);
    expect(after.cursor.index).toBe(i + 1);
  }
  actor.stop();
});

it('isolates a setter that writes through another property', () => {
  const actor = start(
    '<assign location="box.checked" expr="5"/>',
    '<data id="box" expr="({ list: [1], set checked(n) { this.list.push(n); } })"/>'
  );
  const before = actor.getSnapshot().context;
  actor.send({ type: 'GO' });
  expect(actor.getSnapshot().context.box.list).toEqual([1, 5]);
  expect(before.box.list).toEqual([1]);
  actor.stop();
});

it('evaluates a nested computed key once and preserves quoted delimiters', () => {
  const actor = start(`
    <assign location="user [ ['a]b'][cursor.index++] ]" expr="cursor.index"/>
    <assign location="user . items[0][\`key]\`]" expr="7"/>
  `);
  actor.send({ type: 'GO' });
  const { user, cursor } = actor.getSnapshot().context;
  expect(user['a]b']).toBe(1);
  expect(user.items[0]['key]']).toBe(7);
  expect(cursor.index).toBe(1);
  actor.stop();
});
