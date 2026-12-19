// Check the expanded start states and expected results against the pinned JS runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const xstate = require(process.env.XSTATE_JS);
let count = 0;
for (const file of fs.readdirSync(__dirname).filter(name => name.endsWith('.json'))) {
  const { machine, cases } = require('./' + file);
  const model = xstate.machineFromJSON(machine);
  for (const [from, start, events, expected] of cases) {
    const label = file + ' ' + from + ' ' + events;
    const value = from.startsWith('{') ? JSON.parse(from) : from;
    let state = model.resolveState({ value, context: {} });
    assert.deepEqual(state.value, start, label);
    for (const type of events.split(/,\s*/)) {
      [state] = xstate.transition(model, state, { type });
    }
    if (typeof expected === 'string') {
      assert.ok(state.matches(expected), label);
    } else {
      assert.deepEqual(state.value, expected, label);
    }
    count++;
  }
}
assert.equal(count, 110);
