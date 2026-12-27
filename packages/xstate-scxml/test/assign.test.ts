import { createActor } from 'xstate';
import { createMachineFromSCXML } from '../src/index.ts';

function start(assignments: string) {
  return createActor(
    createMachineFromSCXML(`
    <scxml xmlns="http://www.w3.org/2005/07/scxml" version="1.0" datamodel="ecmascript" initial="editing">
      <datamodel>
        <data id="scores" expr="[0, , 0]"/>
        <data id="user" expr="({ name: 'a', items: [{}] })"/>
        <data id="cursor" expr="({ index: 0 })"/>
      </datamodel>
      <state id="editing">
        <transition event="GO">${assignments}</transition>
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
