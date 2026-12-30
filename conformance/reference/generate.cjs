// Records what the JavaScript reference does with each case in cases.json.
//
//   XSTATE_JS=/path/to/node_modules/xstate node generate.cjs          writes expected.json
//   XSTATE_JS=/path/to/node_modules/xstate node generate.cjs --check  fails if it is out of date
//
// Every sequence of up to DEPTH events is sent through the pure transition
// function. Effects never run: each step records what the transition asked
// for, in order, in the form conformance/README.md describes.
const fs = require('node:fs');
const path = require('node:path');

const VERSION = '6.0.0-beta.16';
const DEPTH = 4;

const xstate = require(process.env.XSTATE_JS);
const { version } = require(process.env.XSTATE_JS + '/package.json');
if (version !== VERSION) throw Error(`Expected xstate@${VERSION}, got ${version}`);

const here = (file) => path.join(__dirname, file);
const cases = JSON.parse(fs.readFileSync(here('cases.json'), 'utf8'));

// The names a case lists under `sources` do nothing here: only the request
// to run them is recorded.
function sourcesOf({ actions = [], actors = [] } = {}) {
  const idle = xstate.createAsyncLogic(() => new Promise(() => {}));
  return {
    // The function's name is how JavaScript labels the effect.
    actions: Object.fromEntries(
      actions.map((name) => [name, Object.defineProperty(() => {}, 'name', { value: name })])
    ),
    actors: Object.fromEntries(actors.map((name) => [name, idle]))
  };
}

// An id is the machine's own only if the definition gave it. JavaScript
// reserves the `xstate.` prefix for the ones it makes up.
const named = (id) => (typeof id === 'string' && !id.startsWith('xstate.') ? id : null);

// One effect in the shared form, or nothing for an effect that only
// JavaScript has.
function describe(effect) {
  const { kind, type, params, event, id, delay } = xstate.describeExecutableEffect(effect);
  if (kind === 'action') {
    return { type: 'action', name: type, params: params?.args?.[0] ?? null };
  }
  if (kind === 'emit') return { type: 'emit', event };
  switch (type) {
    case '@xstate.raise':
      return { type: 'schedule', delay, id: named(id) };
    case '@xstate.cancel':
      return { type: 'cancel', id: named(id) };
    // JavaScript creates a child (`@xstate.spawn`) and starts it later in the
    // same step (`@xstate.start`). The start is the shared effect.
    case '@xstate.start':
      return { type: 'start', id };
    case '@xstate.stop':
      return { type: 'stop', id };
    // A finished machine asks its own actor to end. The status says that.
    case '@xstate.terminate':
    case '@xstate.spawn':
      return undefined;
    default:
      throw Error(`No shared form for the effect ${type}`);
  }
}

function record(state, effects) {
  const { value, context, status, output = null, tags } = state;
  return {
    value,
    context,
    status,
    output,
    tags: [...tags].sort(),
    effects: effects.map(describe).filter(Boolean)
  };
}

// What a walk knows besides the snapshot: the timers that were set and not
// cancelled, and the children that are running.
function follow({ timers, children }, effects) {
  timers = [...timers];
  children = new Set(children);
  for (const effect of effects) {
    const { type, id, delay, event } = xstate.describeExecutableEffect(effect);
    // A raise is known by its id and an `after` timer by its event. A raise
    // without an id cannot be replaced or cancelled.
    const key = id ?? (event?.type === 'xstate.after' ? JSON.stringify(event) : undefined);
    const others = () => timers.filter((timer) => key === undefined || timer.key !== key);
    if (type === '@xstate.raise') timers = [...others(), { key, delay, event }];
    else if (type === '@xstate.cancel') timers = others();
    else if (type === '@xstate.start') children.add(id);
    else if (type === '@xstate.stop') children.delete(id);
  }
  return { timers, children };
}

// The name of a step in a sequence, and the event it sends. An entry of
// `events` is an event type, an event object, "@timer" (the timer with the
// shortest delay fires), or `{ "done": id, "output" }` and
// `{ "error": id, "data" }` (a child finishes). A step that cannot happen,
// because no timer is set or the child is not running, ends the sequence.
function stepOf(entry, host) {
  if (entry === '@timer') {
    // The first of the timers with the shortest delay.
    const next = host.timers.reduce((a, b) => (a && a.delay <= b.delay ? a : b), undefined);
    if (!next) return undefined;
    return {
      label: '@timer',
      event: next.event,
      host: { ...host, timers: host.timers.filter((timer) => timer !== next) }
    };
  }
  if (typeof entry === 'string') return { label: entry, event: { type: entry }, host };
  const id = entry.done ?? entry.error;
  if (id === undefined) return { label: entry.type, event: entry, host };
  if (!host.children.has(id)) return undefined;
  const children = new Set(host.children);
  children.delete(id);
  return {
    label: `@${'done' in entry ? 'done' : 'error'}:${id}`,
    event:
      'done' in entry
        ? { type: 'xstate.done.actor', output: entry.output, actorId: id }
        : { type: 'xstate.error.actor', error: entry.data, actorId: id },
    host: { ...host, children }
  };
}

const expected = {
  reference: `xstate@${VERSION}`,
  depth: DEPTH,
  cases: cases.map(({ name, definition, events, sources }) => {
    const machine = xstate.machineFromJSON(definition, sourcesOf(sources));
    const steps = {};
    const walk = ([state, effects], prefix, host) => {
      steps[prefix.join(',')] = record(state, effects);
      if (prefix.length === DEPTH) return;
      host = follow(host, effects);
      for (const entry of events) {
        const step = stepOf(entry, host);
        if (!step) continue;
        walk(xstate.transition(machine, state, step.event), [...prefix, step.label], step.host);
      }
    };
    walk(xstate.initialTransition(machine), [], { timers: [], children: new Set() });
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
