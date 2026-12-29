// Records what the JavaScript reference does with each case in cases.json.
//
//   XSTATE_JS=/path/to/node_modules/xstate node generate.cjs          writes expected.json
//   XSTATE_JS=/path/to/node_modules/xstate node generate.cjs --check  fails if it is out of date
//
// Every sequence of up to DEPTH events is sent through the pure transition
// function. Effects never run.
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '6.0.0-beta.16';
const DEPTH = 4;

const xstate = require(process.env.XSTATE_JS);
const { version } = require(process.env.XSTATE_JS + '/package.json');
if (version !== VERSION) throw Error(`Expected xstate@${VERSION}, got ${version}`);

const here = (file) => path.join(__dirname, file);
const cases = JSON.parse(fs.readFileSync(here('cases.json'), 'utf8'));

function record(state) {
  const { value, context, status, output = null, tags } = state;
  return { value, context, status, output, tags: [...tags].sort() };
}

const expected = {
  reference: `xstate@${VERSION}`,
  depth: DEPTH,
  cases: cases.map(({ name, definition, events }) => {
    const machine = xstate.machineFromJSON(definition);
    const steps = {};
    const walk = (state, prefix) => {
      steps[prefix.join(',')] = record(state);
      if (prefix.length === DEPTH) return;
      for (const type of events) {
        const [next] = xstate.transition(machine, state, { type });
        walk(next, [...prefix, type]);
      }
    };
    walk(xstate.initialTransition(machine)[0], []);
    return { name, steps };
  })
};

// One line per step keeps the file small and its diffs readable.
const text =
  `{"reference":${JSON.stringify(expected.reference)},"depth":${DEPTH},"cases":[\n` +
  expected.cases
    .map(
      ({ name, steps }) =>
        `{"name":${JSON.stringify(name)},"steps":{\n` +
        Object.entries(steps)
          .map(([prefix, step]) => `${JSON.stringify(prefix)}:${JSON.stringify(step)}`)
          .join(',\n') +
        '\n}}'
    )
    .join(',\n') +
  '\n]}\n';
if (process.argv.includes('--check')) {
  if (fs.readFileSync(here('expected.json'), 'utf8') !== text) {
    console.error('expected.json is out of date. Run generate.cjs without --check.');
    process.exit(1);
  }
} else {
  fs.writeFileSync(here('expected.json'), text);
}
