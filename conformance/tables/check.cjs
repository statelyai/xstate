// Checks the start states and expected results of every table against the
// pinned JavaScript package.
//
//   XSTATE_JS=/path/to/node_modules/xstate node check.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const xstate = require(process.env.XSTATE_JS);
const { version } = require(process.env.XSTATE_JS + '/package.json');
if (version !== '6.0.0-beta.16') throw Error(`Expected xstate@6.0.0-beta.16, got ${version}`);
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
