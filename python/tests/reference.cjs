// The reference stays outside the Python package and never executes effects.
const fs = require('node:fs');
const xstate = require(process.env.XSTATE_JS);
const { version } = require(process.env.XSTATE_JS + '/package.json');
if (version !== '6.0.0-beta.12') throw Error('Expected xstate@6.0.0-beta.12');
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
const results = cases.map(({ definition, traces }) => {
  const machine = xstate.machineFromJSON(definition);
  return traces.map(events => {
    let [state] = xstate.initialTransition(machine);
    const trace = [];
    function record() {
      const { value, context, status, output = null, tags } = state;
      trace.push({ value, context, status, output, tags: [...tags].sort() });
    }
    record();
    for (const type of events) {
      [state] = xstate.transition(machine, state, { type });
      record();
    }
    return trace;
  });
});
process.stdout.write(JSON.stringify(results));
